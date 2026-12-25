import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { defaultRoot } from './core/store';

async function call(method: string, path: string, body?: unknown) {
  const { settings } = JSON.parse(readFileSync(join(defaultRoot(), 'db.json'), 'utf8'));
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${settings.apiPort}${path}`, { method, headers: { authorization: `Bearer ${settings.apiToken}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error('ProfileDock is not reachable. Open the app and turn on Automation > Local API.'); }
  const j: any = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

const id = { type: 'string', description: 'Profile ID' };
const brief = (p: any) => ({ id: p.id, name: p.name, group: p.group, tags: p.tags, running: p.running });
const tools: Record<string, { description: string; props: object; required?: string[]; run: (a: any) => Promise<any> }> = {
  list_profiles: { description: 'List browser profiles', props: {}, run: async () => (await call('GET', '/profiles')).map(brief) },
  create_profile: { description: 'Create a browser profile', props: { name: { type: 'string' }, group: { type: 'string' }, startUrls: { type: 'array', items: { type: 'string' } } }, required: ['name'], run: (a) => call('POST', '/profiles', a).then(brief) },
  launch_profile: { description: 'Open a profile. Returns a wsEndpoint for Puppeteer/Playwright and a debuggerAddress for Selenium', props: { id, headless: { type: 'boolean' } }, required: ['id'], run: (a) => call('POST', `/profiles/${encodeURIComponent(a.id)}/launch`, { headless: a.headless }) },
  stop_profile: { description: 'Close a running profile', props: { id }, required: ['id'], run: (a) => call('POST', `/profiles/${encodeURIComponent(a.id)}/stop`) },
  clone_profile: { description: 'Duplicate a profile including its data', props: { id }, required: ['id'], run: (a) => call('POST', `/profiles/${encodeURIComponent(a.id)}/clone`, {}).then(brief) },
  trash_profile: { description: 'Move a profile to the Trash', props: { id }, required: ['id'], run: (a) => call('DELETE', `/profiles/${encodeURIComponent(a.id)}`) },
};

function mcp() {
  const send = (o: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  createInterface({ input: process.stdin }).on('line', async (line) => {
    let m: any;
    try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (m.id === undefined) return;
    if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'profiledock', version: '1.0.0' } } });
    if (m.method === 'ping') return send({ id: m.id, result: {} });
    if (m.method === 'tools/list') return send({ id: m.id, result: { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: { type: 'object', properties: t.props, required: t.required ?? [] } })) } });
    if (m.method === 'tools/call') {
      try {
        const t = Object.hasOwn(tools, m.params.name) ? tools[m.params.name] : undefined;
        if (!t) throw new Error('Unknown tool');
        send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(await t.run(m.params.arguments ?? {})) }] } });
      } catch (e: any) { send({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
      return;
    }
    send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
  });
}

async function main([cmd, arg]: string[]) {
  if (cmd === 'mcp') return mcp();
  const map: Record<string, () => Promise<any>> = {
    list: () => tools.list_profiles.run({}), create: () => tools.create_profile.run({ name: arg }), launch: () => tools.launch_profile.run({ id: arg }),
    stop: () => tools.stop_profile.run({ id: arg }), clone: () => tools.clone_profile.run({ id: arg }), trash: () => tools.trash_profile.run({ id: arg }),
    cookies: () => call('GET', `/profiles/${encodeURIComponent(arg)}/cookies`),
  };
  if (!cmd || !Object.hasOwn(map, cmd) || (cmd !== 'list' && !arg)) { console.log('Usage: profiledock list | create <name> | launch|stop|clone|trash|cookies <profile id> | mcp'); process.exitCode = cmd ? 1 : 0; return; }
  console.log(JSON.stringify(await map[cmd](), null, 2));
}
main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
