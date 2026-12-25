import type { Browser, Page } from './browser';

const WORLD = 'pd_sync';
const LISTEN = `(() => { if (globalThis.__on) return; globalThis.__on = 1;
  const send = (o) => globalThis.pdSync(JSON.stringify(o));
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  for (const t of ['mousedown', 'mouseup']) addEventListener(t, (e) => e.isTrusted && send({ t, x: e.clientX, y: e.clientY, b: e.button, n: e.detail, m: mods(e), w: innerWidth, h: innerHeight }), true);
  for (const t of ['keydown', 'keyup']) addEventListener(t, (e) => e.isTrusted && send({ t, key: e.key, code: e.code, vk: e.keyCode, m: mods(e) }), true);
  addEventListener('paste', (e) => e.isTrusted && send({ t: 'paste', text: e.clipboardData.getData('text/plain') }), true);
  let timer; addEventListener('scroll', () => { clearTimeout(timer); timer = setTimeout(() => send({ t: 'scroll', x: scrollX, y: scrollY }), 80); }, true);
  addEventListener('visibilitychange', () => document.visibilityState === 'visible' && send({ t: 'show' }));
})()`;

interface Child { b: Browser; tabs: Map<string, string>; queue: Promise<any> }

/** Mirrors clicks, typing, scrolling, navigation and tabs from one browser to the others. */
export class Synchronizer {
  private children: Child[];
  private off: (() => void)[] = [];
  private navTimers = new Map<string, NodeJS.Timeout>();
  constructor(readonly main: Browser, children: Browser[]) {
    this.children = children.map((b) => ({ b, tabs: new Map(), queue: Promise.resolve() }));
  }

  async start() {
    const mains = [...this.main.pages.values()];
    for (const c of this.children) {
      const theirs = [...c.b.pages.values()];
      for (const [i, p] of mains.entries()) await this.pair(c, p, theirs[i]?.targetId);
    }
    const on = (e: string, f: (...a: any[]) => void) => { this.main.on(e, f); this.off.push(() => this.main.off(e, f)); };
    on('page', (p: Page) => { this.listen(p); this.each((c) => this.pair(c, p)); });
    on('pageGone', (id: string) => this.each(async (c) => { const t = c.tabs.get(id); c.tabs.delete(id); if (t && c.b.pages.size > 1) await c.b.cdp.send('Target.closeTarget', { targetId: t }); }));
    on('event', (m: string, p: any, page: Page) => {
      if (m === 'Runtime.bindingCalled' && p.name === 'pdSync') this.mirror(JSON.parse(p.payload), page);
      if (m === 'Page.frameNavigated' && !p.frame.parentId) this.followUrl(page, p.frame.url);
      if (m === 'Page.navigatedWithinDocument') this.followUrl(page, p.url);
    });
    await Promise.all(mains.map((p) => this.listen(p)));
  }

  stop() { for (const f of this.off) f(); this.navTimers.forEach(clearTimeout); this.children = []; }

  private each(f: (c: Child) => Promise<any>) { for (const c of this.children) c.queue = c.queue.then(() => f(c)).catch(() => {}); }

  private async listen(p: Page) {
    const send = (m: string, a = {}) => this.main.cdp.send(m, a, p.sessionId);
    await send('Runtime.enable');
    await send('Runtime.addBinding', { name: 'pdSync', executionContextName: WORLD });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: LISTEN, worldName: WORLD, runImmediately: true });
  }

  private async pair(c: Child, p: Page, existing?: string) {
    if (!existing) {
      // A mirrored click may already have opened the matching tab.
      await new Promise((r) => setTimeout(r, 700));
      const used = new Set(c.tabs.values());
      existing = [...c.b.pages.keys()].find((id) => !used.has(id));
    }
    if (!existing) {
      const url = /^https?:/.test(p.url) ? p.url : 'about:blank';
      existing = (await c.b.cdp.send('Target.createTarget', { url })).targetId as string;
      for (let i = 0; i < 50 && !c.b.pages.has(existing); i++) await new Promise((r) => setTimeout(r, 50));
    }
    c.tabs.set(p.targetId, existing);
    const page = c.b.pages.get(existing);
    if (page) await c.b.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, page.sessionId);
  }

  // Clicks usually navigate the children by themselves, so wait before correcting a different address.
  private followUrl(p: Page, url: string) {
    if (!/^https?:/.test(url)) return;
    clearTimeout(this.navTimers.get(p.targetId));
    this.navTimers.set(p.targetId, setTimeout(() => this.each(async (c) => {
      const t = c.b.pages.get(c.tabs.get(p.targetId) ?? '');
      if (!t) return;
      const now = await c.b.evaluate(t, 'location.origin + location.pathname').catch(() => '');
      const u = new URL(url);
      if (now !== u.origin + u.pathname) await c.b.cdp.send('Page.navigate', { url }, t.sessionId);
    }), 1200));
  }

  private mirror(e: any, page: Page) {
    this.each(async (c) => {
      const t = c.b.pages.get(c.tabs.get(page.targetId) ?? '');
      if (!t) return;
      const send = (m: string, a: object) => c.b.cdp.send(m, a, t.sessionId);
      if (e.t === 'mousedown' || e.t === 'mouseup') {
        const v = await c.b.evaluate(t, '({ w: innerWidth, h: innerHeight })');
        const x = Math.min(e.x, v.w - 1), y = Math.min(e.y, v.h - 1), button = ['left', 'middle', 'right'][e.b] ?? 'left';
        if (e.t === 'mousedown') await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await send('Input.dispatchMouseEvent', { type: e.t === 'mousedown' ? 'mousePressed' : 'mouseReleased', x, y, button, clickCount: e.n || 1, modifiers: e.m });
      } else if (e.t === 'keydown' || e.t === 'keyup') {
        if (e.m & 6 && e.key.toLowerCase() === 'v') return; // pasted text arrives as its own event
        const text = e.t === 'keydown' && !(e.m & 6) ? (e.key === 'Enter' ? '\r' : [...e.key].length === 1 ? e.key : undefined) : undefined;
        const commands = e.t === 'keydown' && e.m & (process.platform === 'darwin' ? 4 : 2) && e.key.toLowerCase() === 'a' ? ['selectAll'] : [];
        await send('Input.dispatchKeyEvent', { type: e.t === 'keydown' ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp', key: e.key, code: e.code, windowsVirtualKeyCode: e.vk, modifiers: e.m, text, commands });
      } else if (e.t === 'paste') await send('Input.insertText', { text: e.text });
      else if (e.t === 'scroll') await c.b.evaluate(t, `scrollTo({ left: ${Number(e.x)}, top: ${Number(e.y)}, behavior: 'instant' })`);
      else if (e.t === 'show') await c.b.cdp.send('Target.activateTarget', { targetId: t.targetId });
    });
  }

  all() { return [this.main, ...this.children.map((c) => c.b)]; }
}

export async function arrange(browsers: Browser[], how: 'tile' | 'overlap', s: { width: number; height: number }) {
  const cols = Math.ceil(Math.sqrt(browsers.length)), rows = Math.ceil(browsers.length / cols);
  await Promise.all(browsers.map(async (b, i) => {
    const page = [...b.pages.values()][0];
    if (!page) return;
    const { windowId } = await b.cdp.send('Browser.getWindowForTarget', { targetId: page.targetId });
    const w = Math.floor(s.width / cols), h = Math.floor(s.height / rows);
    const bounds = how === 'tile'
      ? { left: (i % cols) * w, top: (process.platform === 'darwin' ? 30 : 0) + Math.floor(i / cols) * h, width: Math.max(w, 500), height: Math.max(h, 400) }
      : { left: 40 + i * 32, top: 50 + i * 32, width: Math.floor(s.width * 0.7), height: Math.floor(s.height * 0.75) };
    await b.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await b.cdp.send('Browser.setWindowBounds', { windowId, bounds });
  }));
}
