import type { Cookie } from './types';

/** Reads a JSON cookie array (browser-extension or Puppeteer style) or a Netscape cookies.txt file. */
export function parseCookies(text: string): Cookie[] {
  const t = text.trim();
  if (/^[[{]/.test(t)) {
    const j = JSON.parse(t);
    const list: any[] = Array.isArray(j) ? j : j.cookies;
    if (!Array.isArray(list)) throw new Error('No cookie list found in this JSON');
    return list.map((c) => {
      if (!c.name && !c.value || !c.domain) throw new Error('Every cookie needs a name and a domain');
      const same = { strict: 'Strict', lax: 'Lax', none: 'None', no_restriction: 'None' }[String(c.sameSite).toLowerCase()] as Cookie['sameSite'];
      const exp = Number(c.expires ?? c.expirationDate);
      return { name: String(c.name), value: String(c.value ?? ''), domain: c.domain, path: c.path || '/', httpOnly: !!c.httpOnly, secure: !!c.secure || same === 'None', ...(exp > 0 ? { expires: exp } : {}), ...(same ? { sameSite: same } : {}) };
    });
  }
  const out: Cookie[] = [];
  for (let line of t.split(/\r?\n/)) {
    const httpOnly = line.startsWith('#HttpOnly_');
    if (httpOnly) line = line.slice(10);
    if (!line.trim() || line.startsWith('#')) continue;
    const f = line.split('\t');
    if (f.length < 7) throw new Error('This is not a JSON or Netscape cookie file');
    out.push({ domain: f[0], path: f[2], secure: f[3] === 'TRUE', name: f[5], value: f.slice(6).join('\t'), httpOnly, ...(Number(f[4]) > 0 ? { expires: Number(f[4]) } : {}) });
  }
  return out;
}

export function toNetscape(cookies: Cookie[]) {
  return ['# Netscape HTTP Cookie File', ...cookies.map((c) => [(c.httpOnly ? '#HttpOnly_' : '') + c.domain, c.domain.startsWith('.') ? 'TRUE' : 'FALSE', c.path, c.secure ? 'TRUE' : 'FALSE', Math.max(0, Math.round(c.expires ?? 0)), c.name, c.value].join('\t'))].join('\n') + '\n';
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1)!.push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell);
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

export function toCsv(rows: Record<string, string>[], cols: string[]) {
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ''))].map((r) => r.map(q).join(',')).join('\n') + '\n';
}
