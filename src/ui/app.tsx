import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { gpusFor } from '../core/gpus';
import type { Db, Extension, Fingerprint, Profile, Proxy, RunState } from '../core/types';

declare const dock: { call: (m: string, ...a: unknown[]) => Promise<{ ok?: any; error?: string }>; on: (f: (kind: string, data: any) => void) => void };
interface State extends Db {
  windows: boolean;
  running: Record<string, { state: RunState; ip?: string; country?: string; wsEndpoint?: string; debuggerAddress?: string }>;
  browsers: string[]; download: { version: string; percent: number } | null; sync: { main: string; ids: string[] } | null;
}
const call = async (m: string, ...a: unknown[]) => { const r = await dock.call(m, ...a); if (r.error) throw new Error(r.error); return r.ok; };
let toast: (t: string, err?: boolean) => void = () => {};
const act = async (m: string, ...a: unknown[]) => { try { return await call(m, ...a); } catch (e: any) { toast(e.message, true); return undefined; } };
/** Runs an action and reports whether it worked. */
const did = async (msg: string, m: string, ...a: unknown[]) => { try { const r = await call(m, ...a); if (r !== false && r !== null && r !== 0) toast(msg); return true; } catch (e: any) { toast(e.message, true); return false; } };
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const when = (t: number) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

function Modal({ title, children, footer, close, tabs }: { title: string; children: ReactNode; footer: ReactNode; close: () => void; tabs?: ReactNode }) {
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && close(); addEventListener('keydown', f); return () => removeEventListener('keydown', f); });
  return <div className="shade"><div className="modal" role="dialog" aria-label={title}><h2>{title}</h2>{tabs}<div className="in">{children}</div><footer><button onClick={close}>Close</button>{footer}</footer></div></div>;
}
const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <div className="f"><label>{label}</label><div>{children}{hint && <p className="hint">{hint}</p>}</div></div>;
function Select<T extends string>({ value, set, options }: { value: T; set: (v: T) => void; options: [T, string][] }) { return <select value={value} onChange={(e) => set(e.target.value as T)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>; }
const Num = ({ value, set, label }: { value: number; set: (n: number) => void; label: string }) => <input type="number" aria-label={label} title={label} value={value} onChange={(e) => set(Number(e.target.value))} />;

function Editor({ s, profile, close }: { s: State; profile: Profile | null; close: () => void }) {
  const [p, setP] = useState<Partial<Profile>>(profile ?? { name: `Profile ${s.profiles.length + 1}`, group: '', tags: [], notes: '', startUrls: [], proxyId: '', restoreTabs: true, args: '', browserVersion: '', extensions: [] });
  const [fp, setFp] = useState<Partial<Fingerprint>>(profile?.fp ?? { os: s.windows ? 'windows' : 'mac', userAgent: '', language: 'en-US', timezoneMode: 'ip', timezone: '', geoMode: 'ip', latitude: 0, longitude: 0, webrtc: 'proxy', width: 0, height: 0, memory: 8, cores: 8, canvas: 'noise', audio: 'noise', webgl: 'noise', maskMedia: true, videoInputs: 1, audioInputs: 1, audioOutputs: 1, maskFonts: true, dns: '' });
  const [tab, setTab] = useState('General');
  const [urls, setUrls] = useState((p.startUrls ?? []).join('\n')), [tags, setTags] = useState((p.tags ?? []).join(' '));
  const set = (x: Partial<Profile>) => setP({ ...p, ...x }), f = (x: Partial<Fingerprint>) => setFp({ ...fp, ...x });
  const saveIt = async () => {
    const startUrls = words(urls).map((u) => (/^\w+:/.test(u) ? u : `https://${u}`));
    const { lastTabs: _l, lastLaunch: _t, ...rest } = p;
    const body = { ...rest, startUrls, tags: words(tags), fp };
    if (await did('Profile saved', profile ? 'updateProfile' : 'createProfile', ...(profile ? [profile.id, body] : [body]))) close();
  };
  const noise: ['noise' | 'off', string][] = [['noise', 'Add noise'], ['off', 'Real']];
  return <Modal title={profile ? `Edit ${profile.name}` : 'New profile'} close={close} footer={<button className="main" disabled={!p.name?.trim()} onClick={saveIt}>Save profile</button>}
    tabs={<div className="tabs">{['General', 'Network', 'Navigator', 'Hardware', 'Advanced'].map((t) => <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>}>
    {tab === 'General' && <>
      <Field label="Name"><input autoFocus value={p.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="Group"><input list="groups" value={p.group} onChange={(e) => set({ group: e.target.value })} placeholder="No group" /><datalist id="groups">{s.groups.map((g) => <option key={g} value={g} />)}</datalist></Field>
      <Field label="Tags" hint="Separate tags with spaces."><input value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
      <Field label="Start pages" hint="One address per line."><textarea value={urls} onChange={(e) => setUrls(e.target.value)} /></Field>
      <Field label="Reopen last tabs"><input type="checkbox" checked={p.restoreTabs} onChange={(e) => set({ restoreTabs: e.target.checked })} /></Field>
      <Field label="Notes"><textarea value={p.notes} onChange={(e) => set({ notes: e.target.value })} /></Field></>}
    {tab === 'Network' && <>
      <Field label="Proxy" hint="Add proxies on the Proxies page."><Select value={p.proxyId ?? ''} set={(v) => set({ proxyId: v })} options={[['', 'No proxy (your own connection)'], ...s.proxies.map((x): [string, string] => [x.id, `${x.name} (${x.type})`])]} /></Field>
      <Field label="IP protection (WebRTC)" hint={fp.webrtc === 'proxy' ? (p.proxyId ? 'The profile only connects through its proxy. If the proxy stops working, so does the internet in this profile.' : 'Choose a proxy above. This profile will not open without one.') : fp.webrtc === 'real' ? 'WebRTC can show sites your real IP address, even with a proxy.' : 'WebRTC is off. Without a proxy, sites see your own IP address.'}><Select value={fp.webrtc!} set={(v) => f({ webrtc: v })} options={[['proxy', 'Never reveal the real IP'], ['real', 'Real'], ['off', 'Disabled']]} /></Field>
      <Field label="Location"><Select value={fp.geoMode!} set={(v) => f({ geoMode: v })} options={[['ip', 'Match IP address'], ['manual', 'Set manually'], ['prompt', 'Real, ask each time'], ['block', 'Block']]} /></Field>
      {fp.geoMode === 'manual' && <Field label="Latitude, longitude"><div className="row"><Num label="Latitude" value={fp.latitude!} set={(latitude) => f({ latitude })} /><Num label="Longitude" value={fp.longitude!} set={(longitude) => f({ longitude })} /></div></Field>}
      <Field label="Timezone"><Select value={fp.timezoneMode!} set={(v) => f({ timezoneMode: v })} options={[['ip', 'Match IP address'], ['manual', 'Set manually'], ['system', 'This computer']]} /></Field>
      {fp.timezoneMode === 'manual' && <Field label="Timezone name"><Select value={fp.timezone!} set={(v) => f({ timezone: v })} options={[['', 'Choose…'], ...(Intl as any).supportedValuesOf('timeZone').map((z: string): [string, string] => [z, z])]} /></Field>}
      <Field label="Custom DNS" hint="A DNS-over-HTTPS address. With a proxy, the proxy does the lookups."><input value={fp.dns} placeholder="https://cloudflare-dns.com/dns-query" onChange={(e) => f({ dns: e.target.value })} /></Field></>}
    {tab === 'Navigator' && <>
      <Field label="Operating system" hint={`${s.windows ? 'Windows' : 'macOS'} is the most convincing choice because it matches this computer.`}><Select value={fp.os!} set={(os) => f({ os, webglVendor: gpusFor(os)[0][0], webglRenderer: gpusFor(os)[0][1] })} options={[['mac', 'macOS'], ['windows', 'Windows'], ['linux', 'Linux']]} /></Field>
      <Field label="User agent" hint="Leave empty to match the installed browser."><input value={fp.userAgent} placeholder="Match browser" onChange={(e) => f({ userAgent: e.target.value })} /></Field>
      <Field label="Language"><input value={fp.language} onChange={(e) => f({ language: e.target.value.trim() })} /></Field>
      <Field label="Screen size" hint="0 uses the real screen."><div className="row"><Num label="Width" value={fp.width!} set={(width) => f({ width })} /><Num label="Height" value={fp.height!} set={(height) => f({ height })} /></div></Field>
      <Field label="Mask fonts"><input type="checkbox" checked={fp.maskFonts} onChange={(e) => f({ maskFonts: e.target.checked })} /></Field>
      <Field label="Mask media devices"><input type="checkbox" checked={fp.maskMedia} onChange={(e) => f({ maskMedia: e.target.checked })} /></Field>
      {fp.maskMedia && <Field label="Cameras, mics, speakers"><div className="row"><Num label="Cameras" value={fp.videoInputs!} set={(videoInputs) => f({ videoInputs })} /><Num label="Microphones" value={fp.audioInputs!} set={(audioInputs) => f({ audioInputs })} /><Num label="Speakers" value={fp.audioOutputs!} set={(audioOutputs) => f({ audioOutputs })} /></div></Field>}</>}
    {tab === 'Hardware' && <>
      <Field label="Canvas"><Select value={fp.canvas!} set={(v) => f({ canvas: v })} options={[...noise, ['block', 'Block']]} /></Field>
      <Field label="Audio"><Select value={fp.audio!} set={(v) => f({ audio: v })} options={noise} /></Field>
      <Field label="WebGL image"><Select value={fp.webgl!} set={(v) => f({ webgl: v })} options={noise} /></Field>
      <Field label="Graphics vendor" hint="Empty shows the real value."><input value={fp.webglVendor ?? ''} placeholder="Chosen automatically" onChange={(e) => f({ webglVendor: e.target.value })} /></Field>
      <Field label="Graphics renderer"><input value={fp.webglRenderer ?? ''} placeholder="Chosen automatically" onChange={(e) => f({ webglRenderer: e.target.value })} /></Field>
      <Field label="CPU cores"><Num label="CPU cores" value={fp.cores!} set={(cores) => f({ cores })} /></Field>
      <Field label="Memory (GB)"><Num label="Memory" value={fp.memory!} set={(memory) => f({ memory })} /></Field>
      {profile && <button onClick={async () => { const n = await act('randomFingerprint', profile.id); if (n) { setFp({ ...fp, seed: n.fp.seed, webglVendor: n.fp.webglVendor, webglRenderer: n.fp.webglRenderer, cores: n.fp.cores }); toast('New fingerprint ready'); } }}>Get new fingerprint</button>}</>}
    {tab === 'Advanced' && <>
      <Field label="Browser version"><Select value={p.browserVersion ?? ''} set={(v) => set({ browserVersion: v })} options={[['', s.browsers[0]?.startsWith('Google Chrome') ? 'Google Chrome' : 'Newest installed'], ...s.browsers.map((b): [string, string] => [b, b])]} /></Field>
      <Field label="Browser arguments"><input value={p.args} placeholder="--mute-audio" onChange={(e) => set({ args: e.target.value })} /></Field>
      <Field label="Extensions">{s.extensions.length ? s.extensions.map((x) => <div key={x.id}><label><input type="checkbox" disabled={x.allProfiles} checked={x.allProfiles || p.extensions!.includes(x.id)} onChange={(e) => set({ extensions: e.target.checked ? [...p.extensions!, x.id] : p.extensions!.filter((i) => i !== x.id) })} /> {x.name}</label></div>) : <span className="dim">Add extensions on the Extensions page.</span>}</Field></>}
  </Modal>;
}

function Bulk({ s, ids, close }: { s: State; ids: string[] | null; close: () => void }) {
  const [count, setCount] = useState(10), [name, setName] = useState('Profile'), [group, setGroup] = useState(''), [proxies, setProxies] = useState('');
  const [on, setOn] = useState<Record<string, boolean>>({}), [v, setV] = useState({ group: '', addTags: '', proxyId: '', userAgent: '', args: '', startUrls: '', browserVersion: '' });
  if (!ids) return <Modal title="Create many profiles" close={close} footer={<button className="main" onClick={async () => { if (await did('Profiles created', 'bulkCreate', count, name, group, proxies)) close(); }}>Create {count} profiles</button>}>
    <Field label="How many"><Num label="How many" value={count} set={setCount} /></Field>
    <Field label="Name" hint="A number is added to each name."><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Group"><input value={group} onChange={(e) => setGroup(e.target.value)} /></Field>
    <Field label="Proxies (optional)" hint="One per line, shared out in order."><textarea value={proxies} placeholder="socks5://user:password@host:port" onChange={(e) => setProxies(e.target.value)} /></Field></Modal>;
  const row = (k: keyof typeof v, label: string, input: ReactNode) => <Field label={label}><div className="row"><input type="checkbox" aria-label={`Change ${label}`} checked={!!on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} />{on[k] ? input : <span className="dim">Leave as is</span>}</div></Field>;
  const text = (k: keyof typeof v) => <input value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />;
  const go = async () => {
    const patch: any = {};
    if (on.group) patch.group = v.group; if (on.addTags) patch.addTags = words(v.addTags); if (on.proxyId) patch.proxyId = v.proxyId; if (on.args) patch.args = v.args;
    if (on.browserVersion) patch.browserVersion = v.browserVersion; if (on.startUrls) patch.startUrls = words(v.startUrls); if (on.userAgent) patch.fp = { userAgent: v.userAgent };
    if (await did(`${ids.length} profiles updated`, 'bulkUpdate', ids, patch)) close();
  };
  return <Modal title={`Edit ${ids.length} profiles`} close={close} footer={<button className="main" disabled={!Object.values(on).some(Boolean)} onClick={go}>Apply changes</button>}>
    {row('group', 'Group', text('group'))}{row('addTags', 'Add tags', text('addTags'))}
    {row('proxyId', 'Proxy', <Select value={v.proxyId} set={(x) => setV({ ...v, proxyId: x })} options={[['', 'No proxy'], ...s.proxies.map((x): [string, string] => [x.id, x.name])]} />)}
    {row('browserVersion', 'Browser version', <Select value={v.browserVersion} set={(x) => setV({ ...v, browserVersion: x })} options={[['', s.browsers[0]?.startsWith('Google Chrome') ? 'Google Chrome' : 'Newest installed'], ...s.browsers.map((b): [string, string] => [b, b])]} />)}
    {row('userAgent', 'User agent', text('userAgent'))}{row('startUrls', 'Start pages', text('startUrls'))}{row('args', 'Browser arguments', text('args'))}</Modal>;
}

function Cookies({ p, close }: { p: Profile; close: () => void }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const wait = async (f: () => Promise<any>) => { setBusy(true); await f(); setBusy(false); };
  return <Modal title={`Cookies for ${p.name}`} close={close} footer={<button className="main" disabled={busy || !text.trim()} onClick={() => wait(async () => { if (await did('Cookies imported', 'importCookies', p.id, text)) setText(''); })}>{busy ? 'Working…' : 'Import cookies'}</button>}>
    <p className="dim">Paste cookies as JSON or Netscape text, or choose a file.</p><textarea style={{ minHeight: 180 }} value={text} onChange={(e) => setText(e.target.value)} />
    <div className="bar" style={{ marginTop: 10 }}><button onClick={async () => { const t = await act('openText', 'Choose a cookie file'); if (t) setText(t); }}>Choose file…</button>
      <button disabled={!text.trim()} onClick={async () => { const t = await act('convertCookies', text, 'json'); if (t) setText(t); }}>Convert to JSON</button>
      <button disabled={busy} onClick={() => wait(() => did('Cookies exported', 'exportCookiesFile', p.id, 'json'))}>Export JSON…</button><button disabled={busy} onClick={() => wait(() => did('Cookies exported', 'exportCookiesFile', p.id, 'netscape'))}>Export Netscape…</button></div>
    <p className="hint">Exported cookies can sign someone in as you. Keep the file private.</p></Modal>;
}

function Backups({ p, close }: { p: Profile; close: () => void }) {
  const [list, setList] = useState<{ name: string; at: number; size: number }[]>([]), [busy, setBusy] = useState(false);
  const load = async () => setList((await act('listBackups', p.id)) ?? []);
  useEffect(() => { load(); }, []);
  const go = async (msg: string, m: string, ...a: unknown[]) => { setBusy(true); await did(msg, m, ...a); await load(); setBusy(false); };
  return <Modal title={`Backups of ${p.name}`} close={close} footer={<button className="main" disabled={busy} onClick={() => go('Backup made', 'backup', p.id)}>Back up now</button>}>
    {list.length ? <table><tbody>{list.map((b) => <tr key={b.name}><td>{when(b.at)}</td><td className="dim">{(b.size / 1e6).toFixed(1)} MB</td><td className="act"><button disabled={busy} onClick={() => go('Backup restored', 'restoreBackup', p.id, b.name)}>Restore</button></td></tr>)}</tbody></table> : <p className="dim">No backups yet. One is made each time you close the profile.</p>}</Modal>;
}

type Dialog = { k: 'edit'; p: Profile | null } | { k: 'bulk'; ids: string[] | null } | { k: 'cookies' | 'backups'; p: Profile } | null;

function Profiles({ s, group, trash }: { s: State; group: string | null; trash: boolean }) {
  const [q, setQ] = useState(''), [sel, setSel] = useState<string[]>([]), [dlg, setDlg] = useState<Dialog>(null), [menu, setMenu] = useState<{ p: Profile; x: number; y: number } | null>(null), [purge, setPurge] = useState(false);
  useEffect(() => { const f = () => setMenu(null); addEventListener('click', f); return () => removeEventListener('click', f); }, []);
  const needle = q.toLowerCase();
  const list = s.profiles.filter((p) => !!p.deletedAt === trash && (group === null || p.group === group) && [p.name, p.notes, p.group, ...p.tags].join(' ').toLowerCase().includes(needle)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt);
  const chosen = sel.filter((id) => list.some((p) => p.id === id)), on = (id: string) => s.running[id];
  const each = (m: string, ids: string[]) => Promise.all(ids.map((id) => act(m, id)));
  const items: [string, () => void, boolean?][] = menu ? (({ p }) => [
    ['Edit', () => setDlg({ k: 'edit', p })], [p.pinned ? 'Unpin' : 'Pin to top', () => act('updateProfile', p.id, { pinned: !p.pinned })],
    ['Clone with data', () => did('Profile cloned', 'cloneProfile', p.id, true), !!on(p.id)], ['Clone settings only', () => did('Profile cloned', 'cloneProfile', p.id, false)],
    ['Cookies…', () => setDlg({ k: 'cookies', p })], ['Collect cookies', () => { toast('Visiting the collector sites…'); did('Cookie collection finished', 'collectCookies', p.id); }, on(p.id)?.state !== 'running'],
    ['Type clipboard like a person', () => { toast('Click the text field. Typing starts in 3 seconds.'); setTimeout(() => act('typeClipboard', p.id), 3000); }, on(p.id)?.state !== 'running'],
    ['Backups…', () => setDlg({ k: 'backups', p })], ['Save to file…', () => did('Profile saved to file', 'exportProfileFile', p.id), !!on(p.id)], ['Copy profile ID', () => did('Copied', 'copy', p.id)], ['Move to Trash', () => act('trashProfiles', [p.id]), !!on(p.id)],
  ])(menu) as [string, () => void, boolean?][] : [];
  return <><header><h1>{trash ? 'Trash' : group ?? 'Profiles'}</h1><input placeholder="Search" aria-label="Search profiles" value={q} onChange={(e) => setQ(e.target.value)} />
    {!trash && <><button onClick={() => setDlg({ k: 'bulk', ids: null })}>Create many</button><button className="main" onClick={() => setDlg({ k: 'edit', p: null })}>New profile</button></>}</header>
    <div className="body">{chosen.length > 0 && <div className="bar"><b>{chosen.length} selected</b>{trash ? <><button onClick={() => act('restoreProfiles', chosen)}>Restore</button><button className="bad" onClick={() => setPurge(true)}>Delete forever</button></> : <>
      <button onClick={() => each('launch', chosen.filter((i) => !on(i)))}>Start</button><button onClick={() => each('stop', chosen.filter(on))}>Stop</button><button onClick={() => setDlg({ k: 'bulk', ids: chosen })}>Edit</button>
      <button disabled={chosen.length < 2} onClick={() => act('startSync', chosen[0], chosen.slice(1))}>Synchronize</button><button onClick={() => did('CSV exported', 'exportCsvFile', chosen)}>Export CSV</button><button onClick={() => act('trashProfiles', chosen)}>Move to Trash</button></>}<button className="link" onClick={() => setSel([])}>Clear</button></div>}
      {list.length ? <table><thead><tr><th><input type="checkbox" aria-label="Select all" checked={chosen.length === list.length} onChange={(e) => setSel(e.target.checked ? list.map((p) => p.id) : [])} /></th><th>Name</th><th>Group</th><th>Proxy</th><th>{trash ? 'Deleted' : 'Last started'}</th><th /></tr></thead>
        <tbody>{list.map((p) => { const r = on(p.id), px = s.proxies.find((x) => x.id === p.proxyId); return <tr key={p.id} className={chosen.includes(p.id) ? 'sel' : ''} onDoubleClick={() => !trash && setDlg({ k: 'edit', p })} onContextMenu={(e) => { if (!trash) setMenu({ p, x: e.clientX, y: Math.min(e.clientY, innerHeight - 360) }); }}>
          <td><input type="checkbox" aria-label={`Select ${p.name}`} checked={chosen.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} /></td>
          <td><span className="name">{p.pinned && '📌 '}{p.name}</span> {p.tags.map((t) => <span className="tag" key={t}>{t}</span>)}{p.notes && <div className="dim small">{p.notes.split('\n')[0].slice(0, 80)}</div>}</td><td className="dim">{p.group || '–'}</td>
          <td>{px ? px.name : <span className="dim">None</span>}{r?.ip && <div className="small good">{r.ip}{r.country ? ` · ${r.country}` : ''}</div>}</td><td className="dim">{when(trash ? p.deletedAt : p.lastLaunch)}</td>
          <td className="act">{!trash && <>{r ? <button disabled={r.state !== 'running'} onClick={() => act('stop', p.id)}>{{ starting: 'Starting…', running: 'Stop', stopping: 'Stopping…' }[r.state]}</button> : <button className="main" disabled={!s.browsers.length} onClick={() => act('launch', p.id)}>Start</button>}
            <button aria-label={`More actions for ${p.name}`} onClick={(e) => { e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(); setMenu({ p, x: b.right - 210, y: Math.min(b.bottom + 4, innerHeight - 360) }); }}>•••</button></>}</td></tr>; })}</tbody></table>
        : <div className="empty"><h2>{q ? 'No matches' : trash ? 'Trash is empty' : 'No profiles yet'}</h2>{!q && !trash && <>Each profile is a separate browser with its own logins and settings.<br /><button className="main" onClick={() => setDlg({ k: 'edit', p: null })}>New profile</button><button onClick={async () => { const t = await act('openText', 'Choose a CSV file'); if (t) did('Profiles imported', 'importCsv', t); }}>Import CSV</button></>}</div>}</div>
    {menu && <div className="menu" style={{ left: menu.x, top: menu.y }}>{items.map(([l, f, off]) => <button key={l} disabled={off} onClick={f}>{l}</button>)}</div>}
    {dlg?.k === 'edit' && <Editor s={s} profile={dlg.p} close={() => setDlg(null)} />}{dlg?.k === 'bulk' && <Bulk s={s} ids={dlg.ids} close={() => setDlg(null)} />}{dlg?.k === 'cookies' && <Cookies p={dlg.p} close={() => setDlg(null)} />}{dlg?.k === 'backups' && <Backups p={dlg.p} close={() => setDlg(null)} />}
    {purge && <Modal title={`Delete ${chosen.length} profiles forever?`} close={() => setPurge(false)} footer={<button className="bad" onClick={async () => { await act('purgeProfiles', chosen); setPurge(false); }}>Delete forever</button>}><p>This removes their logins, history and backups. It cannot be undone.</p></Modal>}</>;
}

function ProxyEditor({ p, close }: { p: Proxy; close: () => void }) {
  const [v, setV] = useState(p), set = (x: Partial<Proxy>) => setV({ ...v, ...x });
  return <Modal title="Edit proxy" close={close} footer={<button className="main" onClick={async () => { const { lastCheck: _c, hostKey: _h, ...rest } = v; if (await did('Proxy saved', 'updateProxy', p.id, rest)) close(); }}>Save proxy</button>}>
    <Field label="Name"><input value={v.name} onChange={(e) => set({ name: e.target.value })} /></Field><Field label="Group"><input value={v.group} onChange={(e) => set({ group: e.target.value })} /></Field>
    <Field label="Type"><Select value={v.type} set={(type) => set({ type })} options={[['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5'], ['ssh', 'SSH']]} /></Field>
    <Field label="Host and port"><div className="row"><input value={v.host} onChange={(e) => set({ host: e.target.value.trim() })} /><Num label="Port" value={v.port} set={(port) => set({ port })} /></div></Field>
    <Field label="Username"><input value={v.username} onChange={(e) => set({ username: e.target.value })} /></Field><Field label="Password" hint={v.type === 'ssh' ? 'Leave empty to use your SSH agent.' : undefined}><input type="password" value={v.password} onChange={(e) => set({ password: e.target.value })} /></Field>
    <Field label="Rotation link" hint="From your provider. Opening it gives the proxy a new IP address."><input value={v.rotateUrl} onChange={(e) => set({ rotateUrl: e.target.value.trim() })} /></Field></Modal>;
}

function Proxies({ s }: { s: State }) {
  const [adding, setAdding] = useState(false), [text, setText] = useState(''), [group, setGroup] = useState(''), [edit, setEdit] = useState<Proxy | null>(null), [busy, setBusy] = useState<string[]>([]);
  const check = async (ids: string[], m = 'checkProxy') => { setBusy((b) => [...b, ...ids]); await Promise.all(ids.map((id) => act(m, id))); setBusy((b) => b.filter((x) => !ids.includes(x))); };
  return <><header><h1>Proxies</h1><button disabled={!s.proxies.length} onClick={() => did('Proxies exported', 'exportProxiesFile')}>Export</button><button disabled={!s.proxies.length || !!busy.length} onClick={() => check(s.proxies.map((p) => p.id))}>Test all</button><button className="main" onClick={() => setAdding(true)}>Add proxies</button></header>
    <div className="body">{s.proxies.length ? <table><thead><tr><th>Name</th><th>Type</th><th>Group</th><th>Used by</th><th>Last test</th><th /></tr></thead><tbody>{s.proxies.map((p) => <tr key={p.id}><td className="name">{p.name}</td><td>{p.type.toUpperCase()}</td><td className="dim">{p.group || '–'}</td><td>{s.profiles.filter((x) => x.proxyId === p.id && !x.deletedAt).length}</td>
      <td>{busy.includes(p.id) ? 'Testing…' : !p.lastCheck ? <span className="dim">Not tested</span> : p.lastCheck.ok ? <span className="good">{p.lastCheck.ip} · {p.lastCheck.city}, {p.lastCheck.country} · {p.lastCheck.ms} ms</span> : <span className="badt">{p.lastCheck.error}</span>}</td>
      <td className="act"><button onClick={() => check([p.id])}>Test</button>{p.rotateUrl && <button onClick={() => check([p.id], 'rotateProxy')}>New IP</button>}<button onClick={() => setEdit(p)}>Edit</button><button className="bad" onClick={() => act('deleteProxies', [p.id])}>Remove</button></td></tr>)}</tbody></table>
      : <div className="empty"><h2>No proxies yet</h2>Add proxies from any provider, then choose one in a profile's Network tab.<br /><button className="main" onClick={() => setAdding(true)}>Add proxies</button></div>}</div>
    {adding && <Modal title="Add proxies" close={() => setAdding(false)} footer={<button className="main" disabled={!text.trim()} onClick={async () => { if (await did('Proxies added', 'importProxies', text, group)) { setText(''); setAdding(false); } }}>Add proxies</button>}>
      <p className="dim">One per line. Start with <code>http://</code>, <code>https://</code>, <code>socks5://</code> or <code>ssh://</code>.</p><textarea autoFocus style={{ minHeight: 160 }} placeholder={'socks5://user:password@host:port\nhost:port:user:password'} value={text} onChange={(e) => setText(e.target.value)} /><Field label="Group"><input value={group} onChange={(e) => setGroup(e.target.value)} /></Field></Modal>}
    {edit && <ProxyEditor p={edit} close={() => setEdit(null)} />}</>;
}

function Extensions({ s }: { s: State }) {
  const [link, setLink] = useState(''), [busy, setBusy] = useState(false);
  return <><header><h1>Extensions</h1><button className="main" onClick={() => did('Extension added', 'addExtensionFile')}>Add folder or file</button></header><div className="body">
    <section><h3>Add from the Chrome Web Store</h3><div className="f" style={{ gridTemplateColumns: '1fr auto' }}><input placeholder="Paste a Web Store link" aria-label="Web Store link" value={link} onChange={(e) => setLink(e.target.value)} /><button disabled={busy || !link} onClick={async () => { setBusy(true); if (await did('Extension added', 'addFromWebStore', link)) setLink(''); setBusy(false); }}>{busy ? 'Adding…' : 'Add'}</button></div></section>
    {s.extensions.length > 0 && <table><thead><tr><th>Name</th><th>Version</th><th>Use in every profile</th><th /></tr></thead><tbody>{s.extensions.map((e: Extension) => <tr key={e.id}><td className="name">{e.name}</td><td>{e.version}</td><td><input type="checkbox" aria-label={`Use ${e.name} in every profile`} checked={e.allProfiles} onChange={(x) => act('updateExtension', e.id, x.target.checked)} /></td><td className="act"><button className="bad" onClick={() => act('removeExtension', e.id)}>Remove</button></td></tr>)}</tbody></table>}
    <p className="hint">Changes apply the next time a profile starts.</p></div></>;
}

function Sync({ s }: { s: State }) {
  const list = s.profiles.filter((p) => !p.deletedAt), [main, setMain] = useState(''), [kids, setKids] = useState<string[]>([]), [url, setUrl] = useState(''), [text, setText] = useState(''), [min, setMin] = useState(20), [max, setMax] = useState(80), [busy, setBusy] = useState(false);
  const name = (id: string) => s.profiles.find((p) => p.id === id)?.name;
  return <><header><h1>Synchronizer</h1></header><div className="body narrow">{s.sync ? <>
    <section><h3>Main: {name(s.sync.main)}</h3><p className="dim">What you do in this window is repeated in {s.sync.ids.slice(1).map(name).join(', ')}.</p><button onClick={() => act('syncAction', 'tile')}>Tile windows</button> <button onClick={() => act('syncAction', 'overlap')}>Overlap windows</button> <button onClick={() => act('stopSync', false)}>Stop syncing</button> <button className="bad" onClick={() => act('stopSync', true)}>Stop and close all</button></section>
    <section><h3>Open a page everywhere</h3><div className="f" style={{ gridTemplateColumns: '1fr auto' }}><input aria-label="Address" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="example.com" /><button disabled={!url} onClick={() => act('syncAction', 'navigate', url)}>Open</button></div></section>
    <section><h3>Type everywhere</h3><p className="dim">Click a text field in the main window first.</p><textarea value={text} onChange={(e) => setText(e.target.value)} /><Field label="Delay per key (ms)"><div className="row"><Num label="Minimum" value={min} set={setMin} /><Num label="Maximum" value={max} set={setMax} /></div></Field><button disabled={!text} onClick={() => did('Typing finished', 'syncAction', 'type', text, min, max)}>Type text</button></section></>
    : list.length < 2 ? <div className="empty"><h2>You need two profiles</h2>The synchronizer repeats what you do in one profile in the others.</div> : <section><h3>Choose profiles</h3><p className="dim">Clicks, typing, scrolling and pages in the main profile are repeated in the others.</p>
      <Field label="Main profile"><Select value={main} set={setMain} options={[['', 'Choose…'], ...list.map((p): [string, string] => [p.id, p.name])]} /></Field><Field label="Repeat in">{list.filter((p) => p.id !== main).map((p) => <div key={p.id}><label><input type="checkbox" checked={kids.includes(p.id)} onChange={(e) => setKids(e.target.checked ? [...kids, p.id] : kids.filter((x) => x !== p.id))} /> {p.name}</label></div>)}</Field>
      <button className="main" disabled={busy || !main || !kids.some((k) => k !== main)} onClick={async () => { setBusy(true); await act('startSync', main, kids.filter((k) => k !== main)); setBusy(false); }}>{busy ? 'Starting…' : 'Start synchronizer'}</button></section>}</div></>;
}

function Automation({ s }: { s: State }) {
  const [info, setInfo] = useState<any>(null), [port, setPort] = useState(s.settings.apiPort);
  useEffect(() => { act('info').then(setInfo); }, [s]);
  const cli = info ? `node "${info.cli}"` : '';
  return <><header><h1>Automation</h1></header><div className="body narrow"><section><h3>Local API</h3><p className="dim">Lets scripts on this computer start and control profiles with Puppeteer, Playwright or Selenium.</p>
    <Field label="Turn on"><input type="checkbox" checked={s.settings.apiEnabled} onChange={(e) => act('updateSettings', { apiEnabled: e.target.checked })} /></Field><Field label="Port"><div className="row"><Num label="Port" value={port} set={setPort} /><button onClick={() => did('Port saved', 'updateSettings', { apiPort: port })}>Save</button></div></Field>
    <Field label="Status">{info?.apiError ? <span className="badt">{info.apiError}</span> : info?.apiRunning ? <span className="good">Running at http://127.0.0.1:{s.settings.apiPort}</span> : <span className="dim">Off</span>}</Field>
    <Field label="Token" hint="Anyone with this token can control your profiles."><button onClick={() => did('Token copied', 'copy', s.settings.apiToken)}>Copy token</button></Field></section>
    <section><h3>Command line</h3><p><code>{cli} list</code></p><button onClick={() => did('Copied', 'copy', `${cli} list`)}>Copy command</button></section>
    <section><h3>AI assistants (MCP)</h3><p className="dim">Adds ProfileDock to Claude Code.</p><p><code>claude mcp add profiledock -- {cli} mcp</code></p><button onClick={() => did('Copied', 'copy', `claude mcp add profiledock -- ${cli} mcp`)}>Copy command</button></section></div></>;
}

function Settings({ s }: { s: State }) {
  const c = s.settings, [ver, setVer] = useState(''), [sites, setSites] = useState(c.collectorUrls.join('\n')), [from, setFrom] = useState(''), [to, setTo] = useState('');
  return <><header><h1>Settings</h1></header><div className="body narrow"><section><h3>Browsers</h3><p className="dim">{s.browsers[0]?.startsWith('Google Chrome') ? `Profiles use ${s.browsers[0]} by default, in a separate window from your personal Chrome.` : 'Google Chrome is not installed. Profiles will use Chrome for Testing until you install Chrome.'}</p><p className="dim">Available: {s.browsers.join(', ') || 'none'}</p>{s.download ? <p>Downloading {s.download.version}: {s.download.percent}%</p> : <div className="f" style={{ gridTemplateColumns: '1fr auto auto' }}><input aria-label="Version" placeholder="Chrome for Testing version, for example 150" value={ver} onChange={(e) => setVer(e.target.value)} /><button disabled={!ver} onClick={() => did('Browser installed', 'installBrowser', ver)}>Install version</button><button onClick={() => did('Browser is up to date', 'installBrowser', 'stable')}>Get Chrome for Testing</button></div>}</section>
    <section><h3>General</h3><Field label="Appearance"><Select value={c.theme} set={(theme) => act('updateSettings', { theme })} options={[['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']]} /></Field><Field label="Backups per profile" hint="0 turns backups off."><Num label="Backups per profile" value={c.backupsToKeep} set={(n) => act('updateSettings', { backupsToKeep: Math.max(0, Math.floor(n)) })} /></Field><Field label="Ask before quitting"><input type="checkbox" checked={c.confirmExit} onChange={(e) => act('updateSettings', { confirmExit: e.target.checked })} /></Field></section>
    <section><h3>Groups</h3><Field label="Rename or remove"><div className="row"><Select value={from} set={(v) => { setFrom(v); setTo(v); }} options={[['', 'Choose…'], ...s.groups.map((g): [string, string] => [g, g])]} /><input aria-label="New name" placeholder="Empty removes the group" value={to} onChange={(e) => setTo(e.target.value)} /><button disabled={!from} onClick={async () => { if (await did('Group updated', 'renameGroup', from, to.trim())) setFrom(''); }}>Apply</button></div></Field></section>
    <section><h3>Cookie collector sites</h3><textarea value={sites} onChange={(e) => setSites(e.target.value)} /><button onClick={() => did('Sites saved', 'updateSettings', { collectorUrls: words(sites) })}>Save sites</button></section>
    <section><h3>Import profiles</h3><button onClick={() => did('Profiles imported', 'importProfileFile')}>From profile files…</button> <button onClick={async () => { const t = await act('openText', 'Choose a CSV file'); if (t) did('Profiles imported', 'importCsv', t); }}>From CSV…</button></section></div></>;
}

function App() {
  const [s, setS] = useState<State | null>(null), [view, setView] = useState('Profiles'), [group, setGroup] = useState<string | null>(null), [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null), timer = useRef(0);
  toast = (t, err) => { clearTimeout(timer.current); setMsg({ t, err }); timer.current = window.setTimeout(() => setMsg(null), err ? 7000 : 2600); };
  useEffect(() => { const load = () => act('state').then((x) => x && setS(x)); load(); dock.on((k, d) => (k === 'changed' ? load() : toast(d, true))); }, []);
  if (!s) return null;
  const live = s.profiles.filter((p) => !p.deletedAt), go = (v: string, g: string | null = null) => { setView(v); setGroup(g); };
  const nav = (v: string, n?: number, g: string | null = null) => <button key={v + g} className={view === v && group === g ? 'on' : ''} onClick={() => go(v, g)}>{g ?? v}{n !== undefined && <span>{n}</span>}</button>;
  return <div className={`app ${s.windows ? 'win' : ''}`}><aside>{nav('Profiles', live.length)}{s.groups.length > 0 && <h4>Groups</h4>}{s.groups.map((g) => nav('Profiles', live.filter((p) => p.group === g).length, g))}<h4>Tools</h4>{nav('Proxies', s.proxies.length)}{nav('Extensions', s.extensions.length)}{nav('Synchronizer')}{nav('Automation')}<h4>App</h4>{nav('Trash', s.profiles.length - live.length)}{nav('Settings')}</aside>
    <main>{!s.browsers.length && view === 'Profiles' && <div className="bar" style={{ margin: '44px 18px 0' }}>{s.download ? `Downloading browser: ${s.download.percent}%` : <>Install Google Chrome, or download Chrome for Testing, before starting a profile. <button className="main" onClick={() => did('Browser installed', 'installBrowser', 'stable')}>Download Chrome for Testing</button></>}</div>}
      {view === 'Profiles' && <Profiles key={group ?? ''} s={s} group={group} trash={false} />}{view === 'Trash' && <Profiles key="trash" s={s} group={null} trash />}{view === 'Proxies' && <Proxies s={s} />}{view === 'Extensions' && <Extensions s={s} />}{view === 'Synchronizer' && <Sync s={s} />}{view === 'Automation' && <Automation s={s} />}{view === 'Settings' && <Settings s={s} />}</main>
    {msg && <div className={`toast ${msg.err ? 'err' : ''}`} role="status">{msg.t}</div>}</div>;
}
createRoot(document.getElementById('root')!).render(<App />);
