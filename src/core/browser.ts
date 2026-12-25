import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Cdp } from './cdp';
import { injectSource } from './inject';
import { isWindows } from './platform';
import type { Fingerprint, IpInfo, Profile } from './types';


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); });
});

export function splitArgs(s: string): string[] {
  return (s.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map((a) => a.replace(/"/g, ''));
}

/** Arguments that would replace or weaken the proxy. Chrome accepts one or two dashes, and the last value wins. */
const NETWORK_ARG = /^--?(no-proxy-server|proxy-[\w-]+|host-resolver-rules|host-rules|force-webrtc-ip-handling-policy|webrtc-ip-handling-policy|enable-quic|origin-to-force-quic-on|user-data-dir)(=|$)/i;

function mergeJson(file: string, patch: (o: any) => void) {
  let o: any = {};
  if (existsSync(file)) { try { o = JSON.parse(readFileSync(file, 'utf8')); } catch { return; } } // leave unreadable browser files alone
  patch(o);
  writeFileSync(file, JSON.stringify(o));
}

function uaOverride(fp: Fingerprint, realUa: string, version: string) {
  const token = { mac: 'Macintosh; Intel Mac OS X 10_15_7', windows: 'Windows NT 10.0; Win64; x64', linux: 'X11; Linux x86_64' }[fp.os];
  const userAgent = fp.userAgent || realUa.replace('Headless', '').replace(/\([^)]*\)/, `(${token})`);
  const full = /Chrome\/([\d.]+)/.exec(fp.userAgent)?.[1];
  const major = (full ?? version).split('.')[0];
  const fullVersion = full && major !== version.split('.')[0] ? full : version;
  const brands = (v: string, grease: string) => [{ brand: 'Google Chrome', version: v }, { brand: 'Chromium', version: v }, { brand: 'Not_A Brand', version: grease }];
  const lang = fp.language || 'en-US', base = lang.split('-')[0];
  return {
    userAgent, acceptLanguage: base === lang ? lang : `${lang},${base}`,
    platform: { mac: 'MacIntel', windows: 'Win32', linux: 'Linux x86_64' }[fp.os],
    userAgentMetadata: {
      brands: brands(major, '24'), fullVersionList: brands(fullVersion, '24.0.0.0'), fullVersion,
      platform: { mac: 'macOS', windows: 'Windows', linux: 'Linux' }[fp.os],
      platformVersion: { mac: '15.6.0', windows: '15.0.0', linux: '' }[fp.os],
      architecture: fp.os === 'mac' ? 'arm' : 'x86', bitness: '64', model: '', mobile: false, wow64: false,
    },
  };
}

export interface LaunchOptions { exe: string; branded: boolean; dir: string; relay?: string; ip?: IpInfo; extensionDirs: string[]; headless?: boolean; urls: string[]; screen: { width: number; height: number } }
export interface Page { targetId: string; sessionId: string; url: string }

/** One running browser. Emits 'exit', 'page' (Page), 'pageGone' (targetId) and 'event' (method, params, Page). */
export class Browser extends EventEmitter {
  cdp!: Cdp;
  wsEndpoint = '';
  port = 0;
  pages = new Map<string, Page>();
  tabs: string[] = [];
  exited = false;
  private child!: ChildProcess;
  private setups = new Set<Promise<void>>();
  private snapshot?: NodeJS.Timeout;
  private ua!: ReturnType<typeof uaOverride>;
  private source: string;
  private constructor(readonly profile: Profile, private o: LaunchOptions) { super(); this.source = injectSource(profile.fp, this.location()); }

  static async launch(profile: Profile, o: LaunchOptions) {
    const b = new Browser(structuredClone(profile), o);
    try { await b.start(); } catch (e) { b.child?.kill('SIGKILL'); throw e; }
    return b;
  }

  private async start() {
    const { fp } = this.profile, { dir, relay, ip } = this.o;
    mkdirSync(join(dir, 'Default'), { recursive: true });
    // Port 0 would make Chrome report manual browsing as automated, so choose a free port here.
    this.port = await freePort();
    const lang = fp.language || 'en-US';
    const policy = fp.webrtc === 'real' ? 'default' : 'disable_non_proxied_udp';
    mergeJson(join(dir, 'Default/Preferences'), (p) => {
      p.intl = { ...p.intl, accept_languages: lang, selected_languages: lang };
      p.webrtc = { ...p.webrtc, ip_handling_policy: policy };
      p.profile = { ...p.profile, name: this.profile.name, exit_type: 'Normal', exited_cleanly: true };
      // ProfileDock reopens the last tabs itself, after the proxy exit has been checked.
      p.session = { ...p.session, restore_on_startup: 5 };
    });
    mergeJson(join(dir, 'Local State'), (s) => { s.dns_over_https = fp.dns ? { mode: 'secure', templates: fp.dns } : { mode: 'automatic', templates: '' }; if (isWindows) s.background_mode = { ...s.background_mode, enabled: false }; });
    const extra = splitArgs(this.profile.args);
    const unsafe = relay && extra.find((a) => NETWORK_ARG.test(a));
    if (unsafe) throw new Error(`Remove ${unsafe.split('=')[0]} from this profile's browser arguments. It can bypass the proxy.`);
    const w = Math.min(fp.width || this.o.screen.width, this.o.screen.width), h = Math.min(fp.height || this.o.screen.height, this.o.screen.height);
    // Branded Google Chrome ignores --load-extension, so those builds load unpacked extensions over DevTools instead.
    const { branded } = this.o;
    const args = [
      `--user-data-dir=${dir}`, `--remote-debugging-port=${this.port}`, '--no-first-run', '--no-default-browser-check',
      // macOS: keeps saved cookies readable across browser versions and restored backups.
      // Windows: stops Chrome restarting itself, and dropping its arguments, when ProfileDock runs as administrator.
      ...(isWindows ? ['--do-not-de-elevate'] : ['--use-mock-keychain']), '--hide-crash-restore-bubble',
      `--lang=${lang}`, `--force-webrtc-ip-handling-policy=${policy}`, `--window-size=${Math.round(w * 0.9)},${Math.round(h * 0.9)}`,
      ...(relay ? [`--proxy-server=${relay}`, '--proxy-bypass-list=<-loopback>', '--disable-quic'] : []),
      // The proxy looks up every site name itself. Refusing local lookups means a direct connection cannot be made,
      // even if an extension switches the proxy off. WebRTC set to "Real" asks for direct connections, so it is left out.
      // --test-type only hides the warning bar Chrome shows for the rule, which would also change the page height sites see.
      ...(relay && fp.webrtc !== 'real' ? ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--test-type'] : []),
      ...(this.o.extensionDirs.length && branded ? ['--enable-unsafe-extension-debugging'] : []),
      ...(this.o.extensionDirs.length && !branded ? [`--load-extension=${this.o.extensionDirs.join(',')}`, '--disable-features=DisableLoadExtensionCommandLineSwitch'] : []),
      ...(this.o.headless ? ['--headless=new'] : []),
      ...extra, 'about:blank',
    ];
    const tz = this.timezone();
    this.child = spawn(this.o.exe, args, { stdio: 'ignore', env: { ...process.env, ...(tz ? { TZ: tz } : {}) } });
    let spawnError: Error | undefined;
    this.child.on('error', (e) => { spawnError = e; });
    this.child.on('exit', () => { this.exited = true; clearTimeout(this.snapshot); this.emit('exit'); });

    for (let i = 0; ; i++) {
      if (spawnError) throw spawnError;
      if (this.exited) throw new Error('The browser closed while starting. Is this profile already open?');
      if (i > 300) throw new Error('The browser did not start within 30 seconds');
      const v: any = await fetch(`http://127.0.0.1:${this.port}/json/version`).then((r) => r.json()).catch(() => null);
      if (v?.webSocketDebuggerUrl) { this.wsEndpoint = v.webSocketDebuggerUrl; break; }
      await sleep(100);
    }
    this.cdp = await Cdp.connect(this.wsEndpoint);
    this.cdp.on('event', (m, p, s) => this.onEvent(m, p, s));
    const v = await this.cdp.send('Browser.getVersion');
    this.ua = uaOverride(fp, v.userAgent, v.product.split('/')[1]);
    if (branded) for (const path of this.o.extensionDirs) await this.cdp.send('Extensions.loadUnpacked', { path });
    // Chrome drops an emulated location when a tab leaves its New Tab page, and would then give sites this computer's real one.
    // So Chrome is never allowed the real location, and the page script answers with the profile's location instead.
    if (fp.geoMode !== 'prompt') await this.cdp.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'denied' });
    await this.cdp.send('Target.setDiscoverTargets', { discover: true });
    await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await Promise.all(this.setups);
    if (fp.geoMode !== 'prompt') await this.forgetLocation();
    await this.show(this.o.urls);
  }

  /** Opens the profile's tabs. Called after a proxy profile has proved which IP the browser is using. */
  async show(urls: string[]) {
    const first = [...this.pages.values()][0];
    const [url, ...rest] = urls;
    if (url && first) await this.cdp.send('Page.navigate', { url }, first.sessionId).catch(() => {});
    for (const u of rest) await this.cdp.send('Target.createTarget', { url: u, background: true });
  }

  /** Public IP seen by pages in this browser, which is the address sites use for location. */
  async exitIp(): Promise<IpInfo> {
    const page = [...this.pages.values()][0];
    if (!page) throw new Error('The browser has no tab to check the IP address');
    const read = (url: string) => this.evaluate(page, `fetch(${JSON.stringify(url)}, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('IP lookup returned ' + r.status); return r.json(); })`);
    try {
      const j = await read('https://ipinfo.io/json');
      const [latitude, longitude] = String(j.loc).split(',').map(Number);
      if (!j.ip || !j.country) throw new Error('Incomplete IP data');
      return { ip: j.ip, country: j.country, city: j.city, timezone: j.timezone, latitude, longitude };
    } catch (first) {
      try {
        const j = await read('https://ipwho.is/');
        if (!j.success || !j.ip) throw new Error(j.message || 'IP lookup failed');
        return { ip: j.ip, country: j.country_code, city: j.city, timezone: j.timezone?.id, latitude: j.latitude, longitude: j.longitude };
      } catch { throw first; }
    }
  }

  /** The location sites are told, or undefined when they are refused or asked for the real one. */
  private location() {
    const { fp } = this.profile;
    return fp.geoMode === 'manual' ? fp : fp.geoMode === 'ip' ? this.o.ip : undefined;
  }

  /** Google keeps the last location it was given in the UULE cookie and goes on using it. It may hold the real one. */
  private async forgetLocation() {
    const { cookies } = await this.cdp.send('Storage.getCookies');
    const page = [...this.pages.values()][0];
    if (page) for (const c of cookies) if (c.name === 'UULE') await this.cdp.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path }, page.sessionId);
  }

  timezone() {
    const { fp } = this.profile;
    return fp.timezoneMode === 'manual' ? fp.timezone : fp.timezoneMode === 'ip' ? this.o.ip?.timezone ?? '' : '';
  }

  private onEvent(method: string, p: any, sessionId?: string) {
    if (method === 'Target.attachedToTarget') {
      const job = this.setup(p.sessionId, p.targetInfo).catch(() => {}).finally(() => this.setups.delete(job));
      this.setups.add(job);
    } else if (method === 'Target.targetInfoChanged') {
      const page = this.pages.get(p.targetInfo.targetId);
      if (page) { page.url = p.targetInfo.url; this.remember(); }
    } else if (method === 'Target.targetDestroyed' && this.pages.delete(p.targetId)) {
      this.remember();
      this.emit('pageGone', p.targetId);
    }
    const page = sessionId && [...this.pages.values()].find((x) => x.sessionId === sessionId);
    if (page) this.emit('event', method, p, page);
  }

  // Closing a window destroys its tabs one by one, so only a list that has settled counts as "open tabs".
  private remember() {
    clearTimeout(this.snapshot);
    this.snapshot = setTimeout(() => { this.tabs = [...this.pages.values()].map((x) => x.url).filter((u) => /^https?:/.test(u)); }, 1500);
  }

  private async setup(s: string, info: any) {
    const { fp } = this.profile, send = (m: string, p = {}) => this.cdp.send(m, p, s);
    const jobs: Promise<any>[] = [];
    const ours = !/^(chrome-extension|devtools|chrome):/.test(info.url);
    if (info.type === 'page' || info.type === 'iframe') {
      jobs.push(send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }));
      jobs.push(send('Emulation.setUserAgentOverride', this.ua));
      jobs.push(send('Emulation.setLocaleOverride', { locale: (fp.language || 'en-US').replace('-', '_') }));
      const tz = this.timezone();
      if (tz) jobs.push(send('Emulation.setTimezoneOverride', { timezoneId: tz }));
      jobs.push(send('Page.enable'));
      jobs.push(send('Page.addScriptToEvaluateOnNewDocument', { source: this.source, runImmediately: true }));
    } else if (/worker/.test(info.type) && ours) {
      jobs.push(send('Emulation.setUserAgentOverride', this.ua));
      jobs.push(send('Runtime.evaluate', { expression: this.source }));
    }
    // Commands are handled in order, so the target resumes only after every override above is in place.
    jobs.push(send('Runtime.runIfWaitingForDebugger'));
    await Promise.allSettled(jobs);
    if (info.type === 'page') {
      const page = { targetId: info.targetId, sessionId: s, url: info.url };
      this.pages.set(info.targetId, page);
      this.remember();
      this.emit('page', page);
    }
  }

  async evaluate(page: Page, expression: string) {
    const r = await this.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page.sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  async activePage(): Promise<Page> {
    const pages = [...this.pages.values()];
    for (const test of ['document.hasFocus()', 'document.visibilityState === "visible"'])
      for (const p of pages) if (await this.evaluate(p, test).catch(() => false)) return p;
    if (!pages[0]) throw new Error('This profile has no open tab');
    return pages[0];
  }

  async type(page: Page, text: string, min: number, max: number) {
    for (const ch of text) {
      if (ch === '\n') {
        const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...k }, page.sessionId);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k }, page.sessionId);
      } else {
        const vk = /[a-z0-9 ]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : 0;
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch, windowsVirtualKeyCode: vk }, page.sessionId);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, windowsVirtualKeyCode: vk }, page.sessionId);
      }
      await sleep(min + Math.random() * Math.max(0, max - min));
    }
  }

  async close() {
    if (this.exited) return;
    const gone = new Promise<void>((r) => this.once('exit', r));
    this.cdp.send('Browser.close').catch(() => {});
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 10_000);
    await gone;
    clearTimeout(timer);
  }
}
