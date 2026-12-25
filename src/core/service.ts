import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { detectBrowserPlatform, getInstalledBrowsers, install, resolveBuildId, Browser as Kind } from '@puppeteer/browsers';
import { Browser } from './browser';
import { parseCookies, parseCsv, toCsv, toNetscape } from './data';
import { lookupIp, openRelay, parseProxy, proxyToString, type Relay } from './proxy';
import { chromePaths, installedChromeVersion, isWindows, tarPath } from './platform';
import { newFingerprint, newProfile, Store } from './store';
import { arrange, Synchronizer } from './sync';
import type { Cookie, Fingerprint, IpInfo, Profile, Proxy, ProxyCheck, RunState, Settings } from './types';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CACHES = ['Cache', 'Code Cache', 'GPUCache', 'GraphiteDawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache', 'component_crx_cache', 'Singleton*', 'lockfile', 'DevToolsActivePort'].map((x) => `--exclude=${x}`);
const CSV = ['name', 'group', 'tags', 'notes', 'proxy', 'startUrls', 'userAgent', 'language', 'timezone'];
const byVersion = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });
const SYSTEM_CHROME = chromePaths();
/** Windows can keep a browser's files locked for a moment after it closes. Removing and renaming there needs a few tries. */
const GONE = { recursive: true, force: true, ...(isWindows ? { maxRetries: 10, retryDelay: 200 } : {}) };
const move = async (from: string, to: string) => { for (let i = 0; ; i++) try { renameSync(from, to); return; } catch (e) { if (!isWindows || i >= 20) throw e; await sleep(250); } };
/** Cookies waiting to be loaded the first time an imported profile opens. */
const PENDING = 'profiledock-cookies.json';

interface Running { state: RunState; browser?: Browser; relay?: Relay; ip?: string; country?: string; done?: Promise<void> }

/** Everything the app can do. The window, local API, CLI and MCP server all go through this class. */
export class Service extends EventEmitter {
  running = new Map<string, Running>();
  screen = { width: 1440, height: 870 };
  download: { version: string; percent: number } | null = null;
  private sync: { s: Synchronizer; mainId: string; ids: string[] } | null = null;
  private busy = new Set<string>();
  private chromeInfo: { exe: string; version: string; label: string } | null | undefined;
  constructor(readonly store = new Store()) {
    super();
    // Older profiles were pinned to Chrome for Testing because that was the only browser.
    if (!this.store.db.settings.installedChrome) {
      if (SYSTEM_CHROME.some((exe) => existsSync(exe))) for (const p of this.store.db.profiles) if (/^\d+\.\d+\.\d+\.\d+$/.test(p.browserVersion)) p.browserVersion = '';
      this.store.db.settings.installedChrome = true;
      this.store.save();
    }
  }

  private changed(save = true) { if (save) this.store.save(); this.emit('changed'); }

  async state() {
    const { db } = this.store;
    return {
      ...db,
      running: Object.fromEntries([...this.running].map(([id, r]) => [id, { state: r.state, ip: r.ip, country: r.country, wsEndpoint: r.browser?.wsEndpoint, debuggerAddress: r.browser?.port ? `127.0.0.1:${r.browser.port}` : undefined }])),
      windows: isWindows, browsers: await this.browsers(), download: this.download,
      sync: this.sync && { main: this.sync.mainId, ids: this.sync.ids },
    };
  }

  // ---- browsers
  private async systemChrome() {
    if (this.chromeInfo !== undefined) return this.chromeInfo;
    for (const exe of SYSTEM_CHROME) {
      if (!existsSync(exe)) continue;
      try {
        const version = isWindows ? installedChromeVersion(exe) : (await run(exe, ['--version'])).stdout.trim().replace(/^Google Chrome\s+/i, '');
        return (this.chromeInfo = { exe, version, label: version ? `Google Chrome ${version}` : 'Google Chrome' });
      } catch { return (this.chromeInfo = { exe, version: '', label: 'Google Chrome' }); }
    }
    return (this.chromeInfo = null);
  }
  private async testingBrowsers() {
    const all = await getInstalledBrowsers({ cacheDir: join(this.store.root, 'browsers') });
    return all.filter((b) => b.browser === Kind.CHROME).sort((a, b) => byVersion(a.buildId, b.buildId));
  }
  async browsers() {
    const sys = await this.systemChrome();
    return [...(sys ? [sys.label] : []), ...(await this.testingBrowsers()).map((b) => b.buildId)];
  }
  private async exe(version: string) {
    const sys = await this.systemChrome();
    if (sys && (!version || version === 'system' || version === sys.label || version === sys.version)) return sys.exe;
    const all = await this.testingBrowsers();
    const hit = version ? all.find((b) => b.buildId === version) : all[0];
    if (!hit) throw new Error(version ? `Browser ${version} is not installed. Install Google Chrome, or add a version in Settings.` : 'Install Google Chrome, or download a browser in Settings.');
    return hit.executablePath;
  }
  async installBrowser(version = 'stable') {
    if (this.download) throw new Error('A browser download is already running');
    this.download = { version, percent: 0 };
    this.changed(false);
    try {
      const buildId = await resolveBuildId(Kind.CHROME, detectBrowserPlatform()!, version.trim() || 'stable');
      let last = -1;
      await install({ browser: Kind.CHROME, buildId, cacheDir: join(this.store.root, 'browsers'), downloadProgressCallback: (got: number, total: number) => {
        const percent = Math.floor((got / total) * 100);
        if (percent !== last) { last = percent; this.download = { version: buildId, percent }; this.changed(false); }
      } });
      return buildId;
    } finally { this.download = null; this.changed(false); }
  }

  // ---- profiles
  createProfile(p: Partial<Profile> = {}) {
    const n = newProfile(p);
    this.addGroup(n.group);
    this.store.db.profiles.push(n);
    this.changed();
    return n;
  }
  bulkCreate(count: number, prefix: string, group = '', proxies = '') {
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('Choose between 1 and 1000 profiles');
    const parsed = proxies.split('\n').filter((l) => l.trim()).map((l) => this.addProxy(parseProxy(l)));
    this.addGroup(group);
    const made = Array.from({ length: count }, (_, i) => newProfile({ name: `${prefix || 'Profile'} ${i + 1}`, group, proxyId: parsed[i % parsed.length]?.id ?? '' }));
    this.store.db.profiles.push(...made);
    this.changed();
    return made;
  }
  updateProfile(id: string, patch: Partial<Profile>) {
    const p = this.store.profile(id);
    this.needSameNetwork(p, patch);
    const { id: _i, createdAt: _c, fp, ...rest } = patch;
    Object.assign(p, rest, { fp: { ...p.fp, ...fp } });
    this.addGroup(p.group);
    this.changed();
    return p;
  }
  bulkUpdate(ids: string[], patch: Omit<Partial<Profile>, 'fp'> & { fp?: Partial<Fingerprint>; addTags?: string[] }) {
    const { addTags, fp, ...rest } = patch;
    for (const id of ids) this.needSameNetwork(this.store.profile(id), patch); // check all before changing any
    for (const id of ids) {
      const p = this.store.profile(id);
      this.updateProfile(id, { ...rest, ...(addTags ? { tags: [...new Set([...p.tags, ...addTags])] } : {}), fp: fp as Fingerprint });
    }
  }
  randomFingerprint(id: string) {
    const { seed, webglRenderer, webglVendor, cores } = newFingerprint(this.store.profile(id).fp.os);
    return this.updateProfile(id, { fp: { seed, webglRenderer, webglVendor, cores } as Fingerprint });
  }
  cloneProfile(id: string, withData = true) {
    const p = this.store.profile(id);
    if (withData) this.needStopped(id);
    const { seed } = newFingerprint();
    const n = newProfile({ ...structuredClone(p), name: `${p.name} copy`, pinned: false, fp: { ...p.fp, seed } });
    this.store.db.profiles.push(n);
    if (withData && existsSync(this.store.dir(id))) cpSync(this.store.dir(id), this.store.dir(n.id), { recursive: true, verbatimSymlinks: true });
    this.changed();
    return n;
  }
  trashProfiles(ids: string[]) {
    ids.forEach((id) => this.needStopped(id));
    ids.forEach((id) => { this.store.profile(id).deletedAt = Date.now(); });
    this.changed();
  }
  restoreProfiles(ids: string[]) { ids.forEach((id) => { this.store.profile(id).deletedAt = 0; }); this.changed(); }
  purgeProfiles(ids: string[]) {
    for (const id of ids) {
      if (!this.store.profile(id).deletedAt) throw new Error('Move the profile to Trash first');
      rmSync(this.store.dir(id), GONE);
      rmSync(this.store.backupDir(id), GONE);
      this.store.db.profiles = this.store.db.profiles.filter((p) => p.id !== id);
    }
    this.changed();
  }
  addGroup(name: string) { if (name && !this.store.db.groups.includes(name)) { this.store.db.groups.push(name); this.changed(); } }
  renameGroup(from: string, to: string) {
    const { db } = this.store;
    db.groups = [...new Set(db.groups.map((g) => (g === from ? to : g)).filter(Boolean))];
    for (const p of db.profiles) if (p.group === from) p.group = to;
    this.changed();
  }
  private needStopped(id: string) { if (this.running.has(id) || this.busy.has(id)) throw new Error(`Stop "${this.store.profile(id).name}" first`); }

  /** An open browser keeps the connection it started with, so saving a new proxy would look applied while the old connection stays in use. */
  private needSameNetwork(p: Profile, patch: { proxyId?: string; fp?: Partial<Fingerprint> }) {
    if (!this.running.has(p.id)) return;
    if ((patch.proxyId !== undefined && patch.proxyId !== p.proxyId) || (patch.fp?.webrtc !== undefined && patch.fp.webrtc !== p.fp.webrtc)) throw new Error(`Stop "${p.name}" before changing its proxy or IP protection`);
  }

  // ---- launch and stop
  async launch(id: string, opts: { headless?: boolean; blank?: boolean } = {}) {
    const p = this.store.profile(id);
    if (p.deletedAt) throw new Error('This profile is in the Trash');
    this.needStopped(id);
    const protect = p.fp.webrtc === 'proxy'; // "Never reveal the real IP"
    if (protect && !p.proxyId) throw new Error(`"${p.name}" is set to never reveal the real IP but has no proxy. Choose a proxy in its Network tab, or change that setting to use your own connection.`);
    const r: Running = { state: 'starting' };
    this.running.set(id, r);
    this.changed(false);
    try {
      const exe = await this.exe(p.browserVersion);
      let ip;
      let direct: IpInfo | undefined;
      if (p.proxyId) {
        const proxy = this.proxy(p.proxyId);
        r.relay = await openRelay(proxy, (k) => { proxy.hostKey = k; this.store.save(); });
        // Never open a profile whose proxy is down: sites would not load, or worse, see the wrong location.
        try { ip = await lookupIp(r.relay.url); } catch (e: any) { throw new Error(`Proxy "${proxy.name}" is not working: ${e.message}`); }
        direct = await lookupIp().catch(() => undefined);
        if (protect && !direct) throw new Error(`Could not look up this computer's own IP address, so "${p.name}" was not opened. Try again.`);
        if (protect && direct?.ip === ip.ip) throw new Error(`Proxy "${proxy.name}" shows this computer's own IP address, so "${p.name}" was not opened`);
      } else if (p.fp.timezoneMode === 'ip' || p.fp.geoMode === 'ip') ip = await lookupIp().catch(() => undefined);
      r.ip = ip?.ip;
      r.country = ip?.country;
      const urls = opts.blank ? [] : p.restoreTabs && p.lastTabs.length ? p.lastTabs : p.startUrls;
      const extensionDirs = this.store.db.extensions.filter((e) => e.allProfiles || p.extensions.includes(e.id)).map((e) => join(this.store.root, 'extensions', e.dir));
      // Keep the first tabs closed until the browser's own exit IP has been checked.
      const browser = await Browser.launch(p, { exe, branded: SYSTEM_CHROME.includes(exe), dir: this.store.dir(id), relay: r.relay?.url, ip, extensionDirs, headless: opts.headless, urls: [], screen: this.screen });
      r.browser = browser;
      if (p.proxyId && ip) {
        try {
          const seen = await browser.exitIp();
          // Without protection, a proxy that exits on this same connection is allowed. A browser that ignores a proxy with a different exit is.
          if (direct?.ip && ip.ip !== direct.ip && seen.ip === direct.ip) throw new Error(`"${p.name}" used this computer's own IP address instead of the proxy`);
          if (seen.country !== ip.country) throw new Error(`"${p.name}" exited in ${seen.country}, but the proxy check was ${ip.country}`);
          r.ip = seen.ip;
          r.country = seen.country;
        } catch (e) {
          await browser.close().catch(() => {});
          throw e;
        }
      }
      const pending = join(this.store.dir(id), PENDING);
      if (existsSync(pending)) {
        await browser.cdp.send('Storage.setCookies', { cookies: JSON.parse(readFileSync(pending, 'utf8')) });
        rmSync(pending);
      }
      await browser.show(urls);
      r.done = new Promise((resolve) => {
        const finish = async () => {
          await r.relay?.close().catch(() => {});
          if (!opts.blank) p.lastTabs = browser.tabs;
          this.running.delete(id);
          if (this.sync?.ids.includes(id)) this.stopSync(this.sync.mainId === id);
          this.changed();
          if (!opts.blank) await this.backup(id).catch((e) => this.emit('warning', `Backup of "${p.name}" failed: ${e.message}`));
          resolve();
        };
        if (browser.exited) finish(); else browser.once('exit', finish);
      });
      r.state = 'running';
      p.lastLaunch = Date.now();
      this.changed();
      return { id, wsEndpoint: browser.wsEndpoint, debuggerAddress: `127.0.0.1:${browser.port}`, ip: r.ip };
    } catch (e) {
      await r.relay?.close().catch(() => {});
      this.running.delete(id);
      this.changed(false);
      throw e;
    }
  }
  async stop(id: string) {
    const r = this.running.get(id);
    if (!r?.browser) return;
    r.state = 'stopping';
    this.changed(false);
    await r.browser.close();
    await r.done;
  }
  async stopAll() { await Promise.all([...this.running.keys()].map((id) => this.stop(id))); }
  private live(id: string) {
    const b = this.running.get(id)?.browser;
    if (!b) throw new Error(`Start "${this.store.profile(id).name}" first`);
    return b;
  }

  // ---- cookies
  private async withBrowser<T>(id: string, f: (b: Browser) => Promise<T>) {
    const already = this.running.get(id)?.browser;
    if (already) return f(already);
    await this.launch(id, { headless: true, blank: true });
    try { return await f(this.live(id)); } finally { await this.stop(id); }
  }
  getCookies(id: string): Promise<Cookie[]> {
    return this.withBrowser(id, async (b) => (await b.cdp.send('Storage.getCookies')).cookies.map((c: any) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, httpOnly: c.httpOnly, secure: c.secure, ...(c.expires > 0 ? { expires: c.expires } : {}), ...(c.sameSite ? { sameSite: c.sameSite } : {}) })));
  }
  async setCookies(id: string, cookies: Cookie[]) {
    await this.withBrowser(id, (b) => b.cdp.send('Storage.setCookies', { cookies }));
    return cookies.length;
  }
  importCookies(id: string, text: string) { return this.setCookies(id, parseCookies(text)); }
  async exportCookies(id: string, format: 'json' | 'netscape') { const c = await this.getCookies(id); return format === 'json' ? JSON.stringify(c, null, 2) : toNetscape(c); }
  convertCookies(text: string, to: 'json' | 'netscape') { const c = parseCookies(text); return to === 'json' ? JSON.stringify(c, null, 2) : toNetscape(c); }
  async collectCookies(id: string, urls = this.store.db.settings.collectorUrls) {
    const b = this.live(id);
    for (const url of urls) {
      if (b.exited) return;
      const { targetId } = await b.cdp.send('Target.createTarget', { url });
      for (let i = 0; i < 4; i++) {
        await sleep(1500 + Math.random() * 1000);
        const page = b.pages.get(targetId);
        if (page) await b.evaluate(page, `scrollBy({ top: ${300 + Math.round(Math.random() * 500)}, behavior: 'smooth' })`).catch(() => {});
      }
      await b.cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  }
  async humanType(id: string, text: string, min = 60, max = 180) { const b = this.live(id); await b.type(await b.activePage(), text, min, max); }

  // ---- proxies
  private proxy(id: string): Proxy {
    const p = this.store.db.proxies.find((x) => x.id === id);
    if (!p) throw new Error('Proxy not found');
    return p;
  }
  addProxy(p: Omit<Proxy, 'id'>) { const n = { ...p, id: randomUUID() }; this.store.db.proxies.push(n); this.changed(); return n; }
  importProxies(text: string, group = '') {
    const list = text.split('\n').filter((l) => l.trim()).map((l, i) => { try { return parseProxy(l); } catch (e: any) { throw new Error(`Line ${i + 1}: ${e.message}`); } });
    return list.map((p) => this.addProxy({ ...p, group }));
  }
  updateProxy(id: string, patch: Partial<Proxy>) {
    const p = this.proxy(id);
    const open = this.store.db.profiles.find((x) => x.proxyId === id && this.running.has(x.id));
    if (open && (['type', 'host', 'port', 'username', 'password'] as const).some((k) => patch[k] !== undefined && patch[k] !== p[k])) throw new Error(`Stop "${open.name}" before changing the proxy it is using`);
    if ((patch.host && patch.host !== p.host) || (patch.port && patch.port !== p.port)) p.hostKey = '';
    Object.assign(p, patch, { id });
    this.changed();
  }
  deleteProxies(ids: string[]) {
    const used = this.store.db.profiles.filter((p) => !p.deletedAt && ids.includes(p.proxyId));
    // Silently removing the proxy would send these profiles out on the real IP address.
    if (used.length) throw new Error(`Still used by: ${used.slice(0, 5).map((p) => p.name).join(', ')}. Change those profiles first.`);
    this.store.db.proxies = this.store.db.proxies.filter((p) => !ids.includes(p.id));
    this.changed();
  }
  async checkProxy(id: string): Promise<ProxyCheck> {
    const p = this.proxy(id), t = Date.now();
    let relay: Relay | undefined, c: ProxyCheck;
    try {
      relay = await openRelay(p, (k) => { p.hostKey = k; });
      const i = await lookupIp(relay.url);
      c = { ok: true, at: t, ms: Date.now() - t, ip: i.ip, country: i.country, city: i.city };
    } catch (e: any) { c = { ok: false, at: t, ms: Date.now() - t, error: e.message }; }
    await relay?.close().catch(() => {});
    p.lastCheck = c;
    this.changed();
    return c;
  }
  async rotateProxy(id: string) {
    const p = this.proxy(id);
    if (!/^https?:\/\//.test(p.rotateUrl)) throw new Error('Add the rotation link from your proxy provider first');
    const r = await fetch(p.rotateUrl, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`The rotation link returned ${r.status}`);
    return this.checkProxy(id);
  }
  exportProxies() { return this.store.db.proxies.map(proxyToString).join('\n') + '\n'; }

  // ---- extensions
  async addExtension(path: string) {
    const dir = randomUUID(), dest = join(this.store.root, 'extensions', dir);
    try {
      if (statSync(path).isDirectory()) cpSync(path, dest, { recursive: true });
      else {
        const b = readFileSync(path);
        const start = b.indexOf(Buffer.from([0x50, 0x4b, 3, 4])); // the zip data follows the .crx header
        if (start < 0) throw new Error('This is not a .crx or .zip extension');
        const zip = dest + '.zip';
        writeFileSync(zip, b.subarray(start));
        mkdirSync(dest);
        try { await (isWindows ? run(tarPath(), ['-xf', zip, '-C', dest]) : run('/usr/bin/ditto', ['-xk', zip, dest])); } finally { rmSync(zip, { force: true }); }
      }
      if (!existsSync(join(dest, 'manifest.json'))) throw new Error('No manifest.json found in this extension');
      const m = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
      rmSync(join(dest, '_metadata'), GONE); // Chrome refuses unpacked extensions containing it
      let name = String(m.name);
      const key = /^__MSG_(.+)__$/.exec(name)?.[1];
      const msgs = join(dest, '_locales', m.default_locale ?? 'en', 'messages.json');
      if (key && existsSync(msgs)) { const j = JSON.parse(readFileSync(msgs, 'utf8').replace(/^\uFEFF/, '')); name = Object.entries<any>(j).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1].message ?? name; }
      const e = { id: dir, dir, name, version: String(m.version), allProfiles: false };
      this.store.db.extensions.push(e);
      this.changed();
      return e;
    } catch (e) { rmSync(dest, GONE); throw e; }
  }
  async addFromWebStore(link: string) {
    const id = /[a-p]{32}/.exec(link)?.[0];
    if (!id) throw new Error('Paste a Chrome Web Store link or a 32-letter extension ID');
    const v = (await this.browsers())[0] ?? '140.0.0.0';
    const r = await fetch(`https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${v}&acceptformat=crx2,crx3&x=id%3D${id}%26uc`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok || r.status === 204) throw new Error('The Chrome Web Store did not return this extension');
    const tmp = join(mkdtempSync(join(this.store.root, 'extensions', '.tmp-')), 'e.crx');
    try { writeFileSync(tmp, Buffer.from(await r.arrayBuffer())); return await this.addExtension(tmp); } finally { rmSync(join(tmp, '..'), GONE); }
  }
  updateExtension(id: string, allProfiles: boolean) { const e = this.store.db.extensions.find((x) => x.id === id); if (e) e.allProfiles = allProfiles; this.changed(); }
  removeExtension(id: string) {
    const e = this.store.db.extensions.find((x) => x.id === id);
    if (!e) return;
    this.store.db.extensions = this.store.db.extensions.filter((x) => x !== e);
    for (const p of this.store.db.profiles) p.extensions = p.extensions.filter((x) => x !== id);
    rmSync(join(this.store.root, 'extensions', e.dir), GONE);
    this.changed();
  }

  // ---- backups and transfer files
  private async tarSettled(args: string[]) {
    for (let i = 0; ; i++) try { return await run(tarPath(), args); } catch (e) { if (!isWindows || i >= 5) throw e; await sleep(1000); }
  }
  async backup(id: string, keep = this.store.db.settings.backupsToKeep) {
    if (!keep || !existsSync(this.store.dir(id))) return;
    this.needStopped(id);
    this.busy.add(id);
    try {
      const dir = this.store.backupDir(id);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${Date.now()}.tgz`);
      await this.tarSettled(['-czf', file + '.part', ...CACHES, '-C', this.store.dir(id), '.']);
      await move(file + '.part', file);
      for (const old of this.listBackups(id).slice(keep)) rmSync(join(dir, old.name));
    } finally { this.busy.delete(id); }
  }
  listBackups(id: string) {
    const dir = this.store.backupDir(id);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => /^\d+\.tgz$/.test(f)).map((name) => ({ name, at: parseInt(name), size: statSync(join(dir, name)).size })).sort((a, b) => b.at - a.at);
  }
  async restoreBackup(id: string, name: string) {
    this.needStopped(id);
    if (!this.listBackups(id).some((b) => b.name === name)) throw new Error('Backup not found');
    const dir = this.store.dir(id), next = dir + '.restore', old = dir + '.old';
    this.busy.add(id);
    try {
      rmSync(next, GONE);
      mkdirSync(next);
      await run(tarPath(), ['-xzf', join(this.store.backupDir(id), name), '-C', next]);
      rmSync(old, GONE);
      if (existsSync(dir)) await move(dir, old); // the replaced data stays here until the next restore
      await move(next, dir);
    } finally { this.busy.delete(id); }
  }
  async exportProfile(id: string, file: string) {
    this.needStopped(id);
    const p = this.store.profile(id);
    // Windows ties saved cookies to one user on one PC, and Macs cannot share them with Windows, so carry a readable copy.
    let cookies: Cookie[] | null = null;
    if (existsSync(this.store.dir(id))) try { cookies = await this.getCookies(id); } catch (e: any) {
      if (isWindows) throw new Error(`Could not read this profile's logins, so nothing was saved: ${e.message}`);
      this.emit('warning', `Saved, but the logins in this file will only work on a Mac: ${e.message}`);
    }
    const tmp = mkdtempSync(join(this.store.root, '.export-'));
    this.busy.add(id);
    try {
      const proxy = p.proxyId ? this.proxy(p.proxyId) : null;
      writeFileSync(join(tmp, 'profile.json'), JSON.stringify({ profile: { ...p, extensions: [] }, proxy, platform: process.platform, cookies }), { mode: 0o600 });
      mkdirSync(this.store.dir(id), { recursive: true });
      cpSync(this.store.dir(id), join(tmp, 'data'), { recursive: true, verbatimSymlinks: true });
      await this.tarSettled(['-czf', file, ...CACHES, '-C', tmp, 'profile.json', 'data']);
    } finally { this.busy.delete(id); rmSync(tmp, GONE); }
  }
  async importProfile(file: string) {
    const tmp = mkdtempSync(join(this.store.root, '.import-'));
    try {
      await run(tarPath(), ['-xzf', file, '-C', tmp]);
      const { profile, proxy, platform = 'darwin', cookies } = JSON.parse(readFileSync(join(tmp, 'profile.json'), 'utf8'));
      if (platform !== 'darwin' || isWindows) {
        // The browser cannot read encrypted data from another computer. Leaving it in place could also hide the copied cookies.
        for (const f of ['Cookies', 'Network/Cookies', 'Login Data', 'Login Data For Account']) for (const end of ['', '-journal']) rmSync(join(tmp, 'data/Default', f + end), { force: true });
        const state = join(tmp, 'data/Local State');
        if (existsSync(state)) { const o = JSON.parse(readFileSync(state, 'utf8')); delete o.os_crypt; writeFileSync(state, JSON.stringify(o)); }
        if (cookies?.length) writeFileSync(join(tmp, 'data', PENDING), JSON.stringify(cookies), { mode: 0o600 });
        else if (!cookies) this.emit('warning', `"${profile.name}" was imported without its logins. Save it to a file again with the latest ProfileDock to include them.`);
        if (platform !== process.platform) profile.browserVersion = '';
      }
      const same = proxy && this.store.db.proxies.find((x) => proxyToString(x) === proxyToString(proxy));
      const n = this.createProfile({ ...profile, proxyId: proxy ? (same ?? this.addProxy(proxy)).id : '' });
      await move(join(tmp, 'data'), this.store.dir(n.id));
      return n;
    } finally { rmSync(tmp, GONE); }
  }
  exportCsv(ids: string[]) {
    return toCsv(ids.map((id) => { const p = this.store.profile(id); return { name: p.name, group: p.group, tags: p.tags.join(' '), notes: p.notes, proxy: p.proxyId ? proxyToString(this.proxy(p.proxyId)) : '', startUrls: p.startUrls.join(' '), userAgent: p.fp.userAgent, language: p.fp.language, timezone: p.fp.timezoneMode === 'manual' ? p.fp.timezone : '' }; }), CSV);
  }
  importCsv(text: string) {
    const rows = parseCsv(text);
    if (!rows.length || !('name' in rows[0])) throw new Error(`The CSV needs a "name" column. Supported columns: ${CSV.join(', ')}`);
    const parsed = rows.map((r) => (r.proxy ? parseProxy(r.proxy) : null)); // check every row before creating anything
    return rows.map((r, i) => {
      const px = parsed[i], same = px && this.store.db.proxies.find((x) => proxyToString(x) === proxyToString({ ...px, id: '' }));
      const fp = { ...newFingerprint(), userAgent: r.userAgent ?? '', language: r.language || 'en-US', ...(r.timezone ? { timezoneMode: 'manual' as const, timezone: r.timezone } : {}) };
      return this.createProfile({ name: r.name || `Profile ${i + 1}`, group: r.group ?? '', tags: (r.tags ?? '').split(/\s+/).filter(Boolean), notes: r.notes ?? '', startUrls: (r.startUrls ?? '').split(/\s+/).filter(Boolean), proxyId: px ? (same ?? this.addProxy(px)).id : '', fp });
    });
  }

  // ---- synchronizer
  async startSync(mainId: string, childIds: string[]) {
    const ids = [mainId, ...childIds.filter((x) => x !== mainId)];
    if (ids.length < 2) throw new Error('Choose a main profile and at least one other');
    if (this.sync) this.stopSync(false);
    for (const id of ids) if (!this.running.has(id)) await this.launch(id);
    const s = new Synchronizer(this.live(mainId), ids.slice(1).map((id) => this.live(id)));
    await s.start();
    this.sync = { s, mainId, ids };
    await arrange(s.all(), 'tile', this.screen);
    this.changed(false);
  }
  stopSync(closeAll: boolean) {
    const s = this.sync;
    if (!s) return;
    this.sync = null;
    s.s.stop();
    this.changed(false);
    if (closeAll) for (const id of s.ids) this.stop(id).catch(() => {});
  }
  async syncAction(action: 'tile' | 'overlap' | 'navigate' | 'type', text = '', min = 20, max = 80) {
    if (!this.sync) throw new Error('The synchronizer is not running');
    const all = this.sync.s.all();
    if (action === 'tile' || action === 'overlap') return arrange(all, action, this.screen);
    // Acting on the main browser would be mirrored again, so children are left to the mirror for navigation only.
    if (action === 'navigate') { const p = await all[0].activePage(); await all[0].cdp.send('Page.navigate', { url: /^\w+:/.test(text) ? text : `https://${text}` }, p.sessionId); return; }
    await all[0].type(await all[0].activePage(), text, min, max);
  }

  updateSettings(s: Partial<Settings>) {
    if (s.apiPort !== undefined && (!Number.isInteger(s.apiPort) || s.apiPort < 1024 || s.apiPort > 65535)) throw new Error('Choose a port between 1024 and 65535');
    Object.assign(this.store.db.settings, s);
    this.changed();
    this.emit('settings');
  }
}
