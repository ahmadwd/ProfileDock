import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server as ProxyServer } from 'proxy-chain';
import ssh2 from 'ssh2';
import { startApi } from '../src/core/api';
import { parseCookies, parseCsv, toCsv, toNetscape } from '../src/core/data';
import { gpusFor } from '../src/core/gpus';
import { chromePaths, dataRoot, installedChromeVersion, isWindows, tarPath, windowsChromeVersion } from '../src/core/platform';
import { parseProxy } from '../src/core/proxy';
import { Service } from '../src/core/service';
import { newFingerprint, Store } from '../src/core/store';

const root = mkdtempSync(join(tmpdir(), 'pd-test-'));
symlinkSync(join(dataRoot(), 'browsers'), join(root, 'browsers'), 'junction');
process.env.PROFILEDOCK_HOME = root;
const s = new Service(new Store(root));
s.store.db.settings.backupsToKeep = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => any) => { for (let i = 0; i < 100; i++) { if (await Promise.resolve(f()).catch(() => false)) return; await sleep(100); } throw new Error(`Timed out: ${what}`); };

const siteHits: string[] = [];
const site = http.createServer((q, r) => {
  siteHits.push(q.url!);
  if (q.url === '/w.js') { r.setHeader('content-type', 'text/javascript'); return r.end('postMessage([navigator.userAgent, navigator.hardwareConcurrency, Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language])'); }
  r.setHeader('content-type', 'text/html');
  r.end(`<title>${q.url}</title><body style="margin:0"><input id=i style="position:absolute;left:20px;top:20px;width:300px;height:30px"><button id=b style="position:absolute;left:20px;top:80px;width:100px;height:40px" onclick="this.textContent='clicked'">go</button><div style="height:4000px"></div><script>window.early=[navigator.hardwareConcurrency,Intl.DateTimeFormat().resolvedOptions().timeZone]</script>`);
});
const fixed = { timezoneMode: 'manual', timezone: 'Asia/Tokyo', geoMode: 'manual', latitude: 35.6, longitude: 139.7 } as any;
// The test proxies exit on this Mac's own address, which "Never reveal the real IP" refuses, so most tests switch it off.
const make = (name: string, x: any = {}) => s.createProfile({ name, ...x, fp: { ...fixed, webrtc: 'off', ...x.fp } });
const live = (id: string) => s.running.get(id)!.browser!;
const page = (id: string) => [...live(id).pages.values()][0];
const open = async (id: string, url: string) => { await live(id).cdp.send('Page.navigate', { url }, page(id).sessionId); await until('page load', () => live(id).evaluate(page(id), `document.readyState==='complete' && location.href===${JSON.stringify(url)}`)); };
const PRINT = `(()=>{const c=document.createElement('canvas');c.width=200;c.height=50;const x=c.getContext('2d');x.fillStyle='#269';x.fillRect(0,0,200,50);x.fillStyle='#fff';x.fillText('hello',10,20);return c.toDataURL()})()`;

const tests: Record<string, (base: string) => Promise<void>> = {
  async 'text formats'() {
    assert.deepEqual([parseProxy('h.com:80:u:p:w')].map((p) => [p.type, p.host, p.port, p.username, p.password])[0], ['http', 'h.com', 80, 'u', 'p:w']);
    assert.equal(parseProxy('socks5://a%40b:c%3Ad@h:1').password, 'c:d');
    assert.throws(() => parseProxy('ftp://h:1')); assert.throws(() => parseProxy('nohost'));
    const rows = [{ a: 'x,"y"\nz', b: '' }]; assert.deepEqual(parseCsv(toCsv(rows, ['a', 'b'])), rows);
    const c = [{ name: 'n', value: 'v', domain: '.x.com', path: '/', secure: true, httpOnly: true, expires: 1900000000 }]; assert.deepEqual(parseCookies(toNetscape(c)), c);
    assert.throws(() => parseCookies('garbage'));
  },
  async 'both systems'() {
    const env = { LOCALAPPDATA: 'C:\\Users\\a b\\AppData\\Local', ProgramW6432: 'C:\\Program Files', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', SystemRoot: 'C:\\Windows' };
    assert.equal(dataRoot(true, env), 'C:\\Users\\a b\\AppData\\Local\\ProfileDock'); assert.equal(dataRoot(true, {}, 'C:\\Users\\a'), 'C:\\Users\\a\\AppData\\Local\\ProfileDock');
    assert.equal(dataRoot(false, {}, '/Users/a'), '/Users/a/Library/Application Support/ProfileDock');
    assert.deepEqual(chromePaths(true, env), ['C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\Users\\a b\\AppData\\Local'].map((d) => d + '\\Google\\Chrome\\Application\\chrome.exe'));
    assert.equal(chromePaths(false, {}, '/Users/a')[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    assert.equal(tarPath(true, env), 'C:\\Windows\\System32\\tar.exe'); assert.equal(installedChromeVersion('C:\\none\\chrome.exe'), '');
    const names = ['chrome.exe', '99.0.1.2', '159.0.8154.113', '159.0.8154.99', 'SetupMetrics']; assert.equal(windowsChromeVersion(names), '159.0.8154.113'); assert.equal(windowsChromeVersion(['new_chrome.exe', '159.0.8154.113', '159.0.8154.99']), '159.0.8154.99');
    for (const os of ['mac', 'windows', 'linux'] as const) { const f = newFingerprint(os); assert.ok(f.os === os && gpusFor(os).some(([v, r]) => v === f.webglVendor && r === f.webglRenderer)); }
  },
  async 'browser masking'(base) {
    const a = make('mask A', { fp: { cores: 6, language: 'de-DE' } }), b = make('mask B');
    await Promise.all([a, b].map((p) => s.launch(p.id, { headless: true })));
    await Promise.all([a, b].map((p) => open(p.id, base + '/m')));
    const ev = (x: string, p = a) => live(p.id).evaluate(page(p.id), x);
    assert.deepEqual(await ev('early'), [6, 'Asia/Tokyo'], 'masked before page scripts run');
    assert.equal(await ev('navigator.language'), 'de-DE');
    assert.equal(await ev('/Headless/.test(navigator.userAgent)'), false);
    assert.deepEqual((await ev(`new Promise(r=>{new Worker('/w.js').onmessage=e=>r(e.data)})`)).slice(1), [6, 'Asia/Tokyo', 'de-DE'], 'worker matches page');
    assert.equal(await ev(`new Promise((r,j)=>navigator.geolocation.getCurrentPosition(p=>r(p.coords.latitude),e=>j(e.message)))`), 35.6);
    assert.equal(await ev(`(()=>{const g=document.createElement('canvas').getContext('webgl');g?.getExtension('WEBGL_debug_renderer_info');return g?g.getParameter(37446):${JSON.stringify(a.fp.webglRenderer)}})()`), a.fp.webglRenderer);
    assert.match(await ev('HTMLCanvasElement.prototype.toDataURL.toString()'), /native code/);
    const one = await ev(PRINT); assert.equal(one, await ev(PRINT), 'canvas is stable in one profile'); assert.notEqual(one, await ev(PRINT, b), 'canvas differs between profiles');
    await Promise.all([a, b].map((p) => s.stop(p.id)));
  },
  async 'location never real'(base) {
    // Asks for the position every way a site can. Only reports whether it is the profile's own.
    const where = `(async()=>{const ok=(p)=>p.coords.latitude===35.6&&p.coords.longitude===139.7&&p.toJSON().coords.latitude===35.6&&p instanceof GeolocationPosition?'fake':'REAL';const ask=(m)=>Promise.race([new Promise(r=>navigator.geolocation[m](p=>r(ok(p)),e=>r('error '+e.code))),new Promise(r=>setTimeout(r,4000,'timeout'))]);return [await ask('getCurrentPosition'),await ask('watchPosition'),(await navigator.permissions.query({name:'geolocation'})).state,navigator.hardwareConcurrency,Intl.DateTimeFormat().resolvedOptions().timeZone,navigator.language].join()})()`;
    const want = 'fake,fake,granted,6,Asia/Tokyo,de-DE', fp = { cores: 6, language: 'de-DE' };
    const [p, no] = [make('geo', { fp }), make('geo block', { fp: { ...fp, geoMode: 'block' } })];
    await s.setCookies(p.id, [{ name: 'UULE', value: 'old', domain: '.google.com', path: '/', secure: true, expires: Date.now() / 1000 + 9000 }]);
    await Promise.all([s.launch(p.id), s.launch(no.id, { headless: true })]);
    assert.ok(!(await s.getCookies(p.id)).some((c) => c.name === 'UULE'), 'saved Google location removed');
    const b = live(p.id), go = async (t: any, url: string) => { await b.cdp.send('Page.navigate', { url }, t.sessionId); await until('load', () => b.evaluate(t, `document.readyState==='complete' && location.href===${JSON.stringify(url)}`)); };
    // Like pressing "+": Chrome's own New Tab page first, then a site.
    const { targetId } = await b.cdp.send('Target.createTarget', { url: 'chrome://newtab/' }); await until('new tab', () => b.pages.get(targetId)); await sleep(1000);
    const plus = b.pages.get(targetId)!; await go(plus, base + '/g'); assert.equal(await b.evaluate(plus, where), want, 'tab opened from the New Tab page');
    await go(plus, base.replace('127.0.0.1', 'localhost') + '/g'); assert.equal(await b.evaluate(plus, where), want, 'after changing site');
    await go(page(p.id), base + '/g'); assert.equal(await b.evaluate(page(p.id), where), want, 'first tab');
    // Without the page script Chrome must refuse, not reveal.
    const raw = await b.cdp.send('Page.createIsolatedWorld', { frameId: targetId }, plus.sessionId);
    const r = await b.cdp.send('Runtime.evaluate', { contextId: raw.executionContextId, awaitPromise: true, returnByValue: true, expression: `new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('REAL'),e=>r(e.code)))` }, plus.sessionId);
    assert.equal(r.result.value, 1, 'the browser itself refuses the real location');
    await open(no.id, base + '/g'); assert.match(await live(no.id).evaluate(page(no.id), where), /^error 1,error 1,denied/);
    await Promise.all([p, no].map((x) => s.stop(x.id)));
  },
  async 'visible window'(base) {
    const p = make('window', { startUrls: [base + '/v'], fp: { width: 1512, height: 982 } });
    await s.launch(p.id); await until('start page', () => live(p.id).evaluate(page(p.id), `document.readyState==='complete' && location.pathname==='/v'`));
    assert.equal(live(p.id).pages.size, 1);
    assert.deepEqual(await live(p.id).evaluate(page(p.id), '[navigator.webdriver, screen.width, early[1], navigator.userAgentData.platform]'), [false, 1512, 'Asia/Tokyo', isWindows ? 'Windows' : 'macOS']);
    await s.stop(p.id);
  },
  async 'cookies, clone, backup, transfer'(base) {
    const p = make('data');
    assert.equal(await s.importCookies(p.id, JSON.stringify([{ name: 'k', value: 'one', domain: '127.0.0.1', path: '/', expirationDate: Date.now() / 1000 + 9e5 }])), 1);
    const val = async (id: string) => (await s.getCookies(id)).find((c) => c.name === 'k')?.value;
    assert.equal(await val(p.id), 'one', 'cookie survives a restart');
    await s.backup(p.id, 2);
    await s.importCookies(p.id, '127.0.0.1\tFALSE\t/\tFALSE\t1999999999\tk\ttwo');
    const file = join(root, 'x.profiledock'); await s.exportProfile(p.id, file);
    const c = s.cloneProfile(p.id), i = await s.importProfile(file);
    assert.deepEqual(await Promise.all([p, c, i].map((x) => val(x.id))), ['two', 'two', 'two']);
    await s.restoreBackup(p.id, s.listBackups(p.id)[0].name); assert.equal(await val(p.id), 'one', 'backup restored');
    // A file from a Windows PC: its encrypted cookies are useless here, so the readable copy must be the one that is used.
    const un = mkdtempSync(join(tmpdir(), 'pd-win-')); execFileSync(tarPath(), ['-xzf', file, '-C', un]);
    const j = JSON.parse(readFileSync(join(un, 'profile.json'), 'utf8')); assert.equal(j.platform, process.platform); assert.ok(j.cookies.some((x: any) => x.name === 'k' && x.value === 'two'));
    writeFileSync(join(un, 'profile.json'), JSON.stringify({ ...j, platform: isWindows ? 'darwin' : 'win32', cookies: [{ name: 'k', value: 'pc', domain: '127.0.0.1', path: '/', expires: 1999999999 }] }));
    const other = join(root, 'pc.profiledock'); execFileSync(tarPath(), ['-czf', other, '-C', un, 'profile.json', 'data']); rmSync(un, { recursive: true, force: true });
    const w = await s.importProfile(other); assert.ok(existsSync(join(s.store.dir(w.id), 'profiledock-cookies.json')));
    assert.equal(await val(w.id), 'pc', 'logins move between Windows and Mac'); assert.ok(!existsSync(join(s.store.dir(w.id), 'profiledock-cookies.json')), 'readable copy removed after use'); assert.equal(await val(w.id), 'pc');
    assert.throws(() => s.purgeProfiles([c.id])); s.trashProfiles([c.id]); s.purgeProfiles([c.id]); assert.throws(() => s.store.profile(c.id));
    await s.launch(p.id, { headless: true }); await open(p.id, base + '/tab'); await sleep(1900); await s.stop(p.id);
    assert.deepEqual(s.store.profile(p.id).lastTabs, [base + '/tab']);
  },
  async 'proxies'(base) {
    let hits = 0;
    const px = new ProxyServer({ port: 0, host: '127.0.0.1', prepareRequestFunction: ({ username, password }: any) => { const ok = username === 'u' && password === 'p'; if (ok) hits++; return { requestAuthentication: !ok }; } });
    await px.listen();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    let tunnels = 0;
    const sshd = new ssh2.Server({ hostKeys: [privateKey] }, (c) => { c.on('error', () => {}); c.on('authentication', (a) => (a.method === 'password' && a.password === 'p' ? a.accept() : a.reject(['password']))).on('ready', () => c.on('tcpip', (accept, _r, i) => { tunnels++; const ch = accept(); const o = net.connect(i.destPort, i.destIP); o.on('error', () => ch.close()); ch.on('error', () => o.destroy()); ch.pipe(o).pipe(ch); })); });
    await new Promise<void>((r) => sshd.listen(0, '127.0.0.1', () => r()));
    const [good, ssh, bad] = s.importProxies([`http://u:p@127.0.0.1:${px.port}`, `ssh://u:p@127.0.0.1:${(sshd.address() as AddressInfo).port}`, 'http://127.0.0.1:9'].join('\n'));
    const [a, b, c] = [good, ssh, bad].map((x, n) => make(`px ${n}`, { proxyId: x.id }));
    await assert.rejects(s.launch(c.id, { headless: true }), /not working/); assert.equal(s.running.has(c.id), false);
    await Promise.all([a, b].map((p) => s.launch(p.id, { headless: true })));
    const [h, t] = [hits, tunnels]; await Promise.all([a, b].map((p) => open(p.id, base + '/p')));
    assert.ok(hits > h, 'page used the HTTP proxy'); assert.ok(tunnels > t, 'page used the SSH proxy');
    assert.throws(() => s.deleteProxies([good.id]), /Still used/);
    await Promise.all([a, b].map((p) => s.stop(p.id)));
    assert.ok(s.store.db.proxies.find((x) => x.id === ssh.id)!.hostKey); s.updateProxy(ssh.id, { hostKey: 'other' }); assert.equal((await s.checkProxy(ssh.id)).ok, false, 'changed SSH identity refused');
    await px.close(true); sshd.close();
  },
  async 'proxy kill switch'(base) {
    const px = new ProxyServer({ port: 0, host: '127.0.0.1' }); await px.listen();
    const [x] = s.importProxies(`http://127.0.0.1:${px.port}`), strict = { webrtc: 'proxy' };
    await assert.rejects(s.launch(make('ks none', { fp: strict }).id, { headless: true }), /has no proxy/);
    await assert.rejects(s.launch(make('ks own', { fp: strict, proxyId: x.id }).id, { headless: true }), /own IP address/);
    await assert.rejects(s.launch(make('ks args', { proxyId: x.id, args: '--no-proxy-server' }).id, { headless: true }), /can bypass the proxy/);
    // A hostile extension switches the proxy off, which overrides Chrome's command line.
    const dir = join(root, 'direct'); mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'D', version: '1', permissions: ['proxy'], host_permissions: ['<all_urls>'], background: { service_worker: 'b.js' }, content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] }));
    writeFileSync(join(dir, 'b.js'), `chrome.runtime.onMessage.addListener((m, _s, r) => { chrome.proxy.settings.set({ value: { mode: 'direct' } }, () => chrome.proxy.settings.get({}, (v) => r(v.value.mode + ' ' + v.levelOfControl))); return true; });`);
    writeFileSync(join(dir, 'c.js'), `addEventListener('go', () => chrome.runtime.sendMessage('go', (v) => { document.documentElement.dataset.mode = v; }));`);
    const e = await s.addExtension(dir), a = make('ks page', { proxyId: x.id }), b = make('ks ext', { proxyId: x.id, extensions: [e.id] });
    await Promise.all([a, b].map((p) => s.launch(p.id, { headless: p === b }))); await Promise.all([a, b].map((p) => open(p.id, base + '/k')));
    const look = await live(a.id).evaluate(page(a.id), '[outerHeight - innerHeight, navigator.webdriver]'); assert.ok(look[0] < 120, `no warning bar (${look[0]})`); assert.equal(look[1], false);
    const load = (p: any, url: string) => live(p.id).evaluate(page(p.id), `fetch(${JSON.stringify(url)}, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(8000) }).then(() => 'loaded', () => 'blocked')`);
    const urls = ['https://example.com/', 'https://1.1.1.1/'];
    for (const p of [a, b]) assert.equal(await load(p, urls[0]), 'loaded', 'works while the proxy is up');
    await live(b.id).evaluate(page(b.id), `dispatchEvent(new Event('go'))`); await until('extension took over the proxy', () => live(b.id).evaluate(page(b.id), `document.documentElement.dataset.mode==='direct controlled_by_this_extension'`));
    for (const u of urls) assert.equal(await load(b, u), 'blocked', `direct connection refused: ${u}`);
    assert.throws(() => s.updateProfile(a.id, { proxyId: '' }), /Stop/); assert.throws(() => s.bulkUpdate([a.id], { proxyId: '' }), /Stop/); assert.throws(() => s.updateProxy(x.id, { port: 9 }), /Stop/); s.updateProfile(a.id, { notes: 'still editable', proxyId: x.id });
    await px.close(true);
    for (const u of urls) assert.equal(await load(a, u), 'blocked', `no internet once the proxy is down: ${u}`);
    // Plain HTTP gets an error page from the relay, so count what actually reaches the site.
    await load(a, base + '/ks-down'); assert.ok(!siteHits.includes('/ks-down'), 'plain HTTP did not go around the proxy');
    await Promise.all([a, b].map((p) => s.stop(p.id)));
  },
  async 'synchronizer and typing'(base) {
    const [m, k] = [make('main'), make('child')];
    await Promise.all([m, k].map((p) => s.launch(p.id, { headless: true })));
    await s.startSync(m.id, [k.id]);
    const send = (x: string, a: object) => live(m.id).cdp.send(x, a, page(m.id).sessionId);
    const kid = (x: string) => live(k.id).evaluate(page(k.id), x);
    await send('Page.navigate', { url: base + '/s' }); await until('child follows navigation', () => kid(`location.pathname==='/s' && document.readyState==='complete'`));
    const click = async (x: number, y: number) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
    await click(50, 95); await until('click mirrored', () => kid(`b.textContent==='clicked'`));
    await click(50, 35); await s.syncAction('type', 'Hello, wörld 1', 5, 15);
    assert.equal(await live(m.id).evaluate(page(m.id), 'i.value'), 'Hello, wörld 1'); await until('typing mirrored', () => kid(`i.value==='Hello, wörld 1'`));
    await live(m.id).evaluate(page(m.id), 'scrollTo(0,900)'); await until('scroll mirrored', () => kid('scrollY===900'));
    const { targetId } = await live(m.id).cdp.send('Target.createTarget', { url: base + '/t2' }); await until('tab mirrored', () => [...live(k.id).pages.values()].some((p) => p.url.endsWith('/t2')));
    await live(m.id).cdp.send('Target.closeTarget', { targetId }); await until('tab close mirrored', () => live(k.id).pages.size === 1);
    s.stopSync(true); await until('all closed', () => !s.running.has(m.id) && !s.running.has(k.id));
  },
  async 'extensions'(base) {
    const dir = join(root, 'ext'); mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'T', version: '1', content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] })); writeFileSync(join(dir, 'c.js'), `document.documentElement.dataset.ext='yes'`);
    const e = await s.addExtension(dir), p = make('ext', { extensions: [e.id] });
    await s.launch(p.id, { headless: true }); await open(p.id, base + '/e');
    await until('extension ran', () => live(p.id).evaluate(page(p.id), `document.documentElement.dataset.ext==='yes'`)); await s.stop(p.id);
  },
  async 'API and MCP'() {
    const free = net.createServer(); await new Promise<void>((r) => free.listen(0, () => r())); const port = (free.address() as AddressInfo).port; await new Promise((r) => free.close(r));
    s.updateSettings({ apiPort: port }); const api = await startApi(s), u = `http://127.0.0.1:${port}`, h = { authorization: `Bearer ${s.store.db.settings.apiToken}` };
    assert.equal((await fetch(u + '/profiles')).status, 401); assert.equal((await fetch(u + '/profiles', { headers: { ...h, origin: 'https://evil.test' } })).status, 403);
    const p: any = await (await fetch(u + '/profiles', { method: 'POST', headers: h, body: JSON.stringify({ name: 'api', fp: { ...fixed, webrtc: 'off' } }) })).json();
    const l: any = await (await fetch(`${u}/profiles/${p.id}/launch`, { method: 'POST', headers: h, body: '{"headless":true}' })).json(); assert.match(l.wsEndpoint, /^ws:/);
    assert.ok((await (await fetch(`http://${l.debuggerAddress}/json/version`)).json() as any).Browser);
    const mcp = spawn(process.execPath, [join(__dirname, 'cli.js'), 'mcp'], { env: { ...process.env, PROFILEDOCK_HOME: root } }); let out = ''; mcp.stdout.on('data', (d) => (out += d));
    mcp.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"stop_profile","arguments":{"id":"' + p.id + '"}}}\n');
    await until('MCP reply', () => out.includes('"id":2')); mcp.kill(); assert.ok(!out.includes('isError')); assert.equal(s.running.has(p.id), false);
    api.close(); api.closeAllConnections();
  },
};

(async () => {
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`, only = process.argv[2];
  const failed = (await Promise.all(Object.entries(tests).filter(([n]) => !only || n.includes(only)).map(async ([name, f]) => {
    const t = Date.now();
    try { await f(base); console.log(`ok    ${name} (${Date.now() - t} ms)`); return 0; } catch (e: any) { console.log(`FAIL  ${name}\n${e.stack}`); return 1; }
  }))).reduce((a: number, b) => a + b, 0);
  await s.stopAll().catch(() => {});
  rmSync(root, { recursive: true, force: true }); // the browsers folder is a symlink, so only the link is removed
  console.log(failed ? `${failed} failed` : 'All tests passed'); process.exit(failed ? 1 : 0);
})();
