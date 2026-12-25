import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { Service } from './service';

type Handler = (s: Service, id: string, body: any) => any;
const routes: Record<string, Handler> = {
  'GET /status': (s) => ({ ok: true, running: [...s.running.keys()] }),
  'GET /profiles': (s) => s.store.db.profiles.filter((p) => !p.deletedAt).map((p) => ({ ...p, running: s.running.get(p.id)?.state ?? null })),
  'POST /profiles': (s, _, b) => s.createProfile(b),
  'GET /profiles/:id': (s, id) => s.store.profile(id),
  'PATCH /profiles/:id': (s, id, b) => s.updateProfile(id, b),
  'DELETE /profiles/:id': (s, id) => { s.trashProfiles([id]); return { ok: true }; },
  'POST /profiles/:id/launch': (s, id, b) => s.launch(id, { headless: !!b.headless }),
  'POST /profiles/:id/stop': async (s, id) => { s.store.profile(id); await s.stop(id); return { ok: true }; },
  'POST /profiles/:id/clone': (s, id, b) => s.cloneProfile(id, b.withData !== false),
  'GET /profiles/:id/cookies': (s, id) => s.getCookies(id),
  'PUT /profiles/:id/cookies': async (s, id, b) => ({ imported: await s.importCookies(id, JSON.stringify(b)) }),
  'POST /profiles/:id/type': async (s, id, b) => { await s.humanType(id, String(b.text), b.min, b.max); return { ok: true }; },
  'GET /proxies': (s) => s.store.db.proxies,
  'POST /proxies': (s, _, b) => s.importProxies(String(b.proxy), b.group),
  'POST /proxies/:id/check': (s, id) => s.checkProxy(id),
  'GET /groups': (s) => s.store.db.groups,
};

export function startApi(s: Service): Promise<http.Server> {
  const { apiPort, apiToken } = s.store.db.settings;
  const want = Buffer.from(`Bearer ${apiToken}`);
  const server = http.createServer(async (req, res) => {
    const reply = (code: number, data: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data)); };
    try {
      // Websites open in a browser can reach localhost too, so refuse anything that looks like a web page.
      if (req.headers.origin || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return reply(403, { error: 'Forbidden' });
      const got = Buffer.from(req.headers.authorization ?? '');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return reply(401, { error: 'Missing or wrong API token' });
      const parts = req.url!.split('?')[0].split('/').filter(Boolean);
      const key = `${req.method} /${parts.map((p, i) => (i === 1 ? ':id' : p)).join('/')}`;
      if (!Object.hasOwn(routes, key)) return reply(404, { error: 'Unknown endpoint' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 20e6) return reply(413, { error: 'Too large' }); }
      reply(200, await routes[key](s, parts[1], raw ? JSON.parse(raw) : {}));
    } catch (e: any) { reply(400, { error: e.message }); }
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(apiPort, '127.0.0.1', () => resolve(server)); });
}
