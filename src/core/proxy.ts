import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { Server as RelayServer } from 'proxy-chain';
import { Client } from 'ssh2';
import { sshAgent } from './platform';
import type { IpInfo, Proxy, ProxyType } from './types';

export interface Relay { url: string; close: () => Promise<void> }

/** Accepts type://user:pass@host:port, host:port, host:port:user:pass and user:pass@host:port. */
export function parseProxy(text: string, fallback: ProxyType = 'http'): Omit<Proxy, 'id'> {
  let s = text.trim(), type = fallback;
  const scheme = /^(\w+):\/\//.exec(s);
  if (scheme) {
    const t = scheme[1].toLowerCase().replace('socks5h', 'socks5');
    if (!['http', 'https', 'socks5', 'ssh'].includes(t)) throw new Error(`Unsupported proxy type: ${scheme[1]}`);
    type = t as ProxyType;
    s = s.slice(scheme[0].length);
  }
  let host: string, port: string, username = '', password = '';
  const at = s.lastIndexOf('@');
  if (at >= 0) {
    const auth = s.slice(0, at), c = auth.indexOf(':');
    const dec = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
    username = dec(c < 0 ? auth : auth.slice(0, c));
    password = c < 0 ? '' : dec(auth.slice(c + 1));
    [host, port] = s.slice(at + 1).split(':');
  } else {
    const parts = s.split(':');
    [host, port, username = ''] = parts;
    password = parts.slice(3).join(':');
  }
  const n = Number((port ?? '').replace(/\/$/, ''));
  if (!host || !Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid proxy: expected host:port or type://user:pass@host:port`);
  return { name: `${host}:${n}`, group: '', type, host, port: n, username, password, rotateUrl: '', hostKey: '' };
}

export function proxyToString(p: Proxy) {
  const auth = p.username ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password)}@` : '';
  return `${p.type}://${auth}${p.host}:${p.port}`;
}

/**
 * Every running profile gets a private local relay, even when the proxy needs no login. The relay only ever connects
 * to the proxy, so when the proxy is down requests fail instead of going out directly.
 */
export async function openRelay(p: Proxy, onHostKey: (k: string) => void): Promise<Relay> {
  if (p.type === 'ssh') return sshRelay(p, onHostKey);
  const upstreamProxyUrl = proxyToString(p);
  const server = new RelayServer({ port: 0, host: '127.0.0.1', prepareRequestFunction: () => ({ requestAuthentication: false, upstreamProxyUrl }) });
  await server.listen();
  return { url: `http://127.0.0.1:${server.port}`, close: async () => { await server.close(true); } };
}

function sshRelay(p: Proxy, onHostKey: (k: string) => void): Promise<Relay> {
  return new Promise((resolve, reject) => {
    const ssh = new Client();
    const server = http.createServer((req, res) => {
      let u: URL;
      try { u = new URL(req.url!); } catch { res.writeHead(400).end(); return; }
      // forwardOut throws once the SSH connection is gone.
      try { ssh.forwardOut('127.0.0.1', 0, u.hostname, Number(u.port) || 80, (err, stream) => {
        if (err) { res.writeHead(502).end(); return; }
        const out = http.request({ method: req.method, path: u.pathname + u.search, headers: { ...req.headers, connection: 'close' }, createConnection: () => stream as any }, (r) => {
          res.writeHead(r.statusCode!, r.headers); r.pipe(res);
        });
        out.on('error', () => res.destroy());
        req.pipe(out);
      }); } catch { res.writeHead(502).end(); }
    });
    server.on('connect', (req, sock, head) => {
      const m = /^\[?(.+?)\]?:(\d+)$/.exec(req.url!);
      sock.on('error', () => {});
      if (!m) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      try {
        ssh.forwardOut('127.0.0.1', 0, m[1], Number(m[2]), (err, stream) => {
          if (err) { sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
          stream.on('error', () => sock.destroy());
          sock.on('close', () => stream.destroy());
          sock.write('HTTP/1.1 200 OK\r\n\r\n');
          if (head.length) stream.write(head);
          stream.pipe(sock).pipe(stream);
        });
      } catch { sock.destroy(); }
    });
    ssh.on('ready', () => server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      close: async () => { ssh.end(); server.closeAllConnections(); server.close(); },
    })));
    // The relay keeps its port if SSH drops later, so nothing else can take the port the browser is still using.
    ssh.on('error', (e) => { reject(new Error(`SSH proxy: ${e.message}`)); });
    ssh.connect({
      host: p.host, port: p.port, username: p.username, password: p.password || undefined,
      agent: p.password ? undefined : sshAgent(), readyTimeout: 15_000, keepaliveInterval: 20_000,
      hostVerifier: (key: Buffer) => {
        const fp = createHash('sha256').update(key).digest('base64');
        if (p.hostKey && p.hostKey !== fp) return false; // server identity changed: refuse
        if (!p.hostKey) onHostKey(fp);
        return true;
      },
    });
  });
}

function getJson(host: string, path: string, relay?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Timed out')), 15_000);
    let sock: tls.TLSSocket | undefined;
    let connect: http.ClientRequest | undefined;
    const fail = (e: Error) => { clearTimeout(timer); sock?.destroy(); connect?.destroy(); reject(e); };
    const go = (socket?: any) => {
      sock = tls.connect({ host: socket ? undefined : host, port: 443, socket, servername: host }, () => {
        const req = http.request({ path, headers: { host, accept: 'application/json', 'user-agent': 'curl/8' }, createConnection: () => sock as any }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => {
            clearTimeout(timer); sock?.destroy();
            if (res.statusCode !== 200) return reject(new Error(`IP lookup returned ${res.statusCode}`));
            try { resolve(JSON.parse(body)); } catch { reject(new Error('IP lookup returned invalid data')); }
          });
        });
        req.on('error', fail);
        req.end();
      });
      sock.on('error', fail);
    };
    if (!relay) return go();
    const r = new URL(relay);
    const auth = r.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(r.username)}:${decodeURIComponent(r.password)}`).toString('base64') } : {};
    connect = http.request({ host: r.hostname, port: r.port || 80, method: 'CONNECT', path: `${host}:443`, headers: auth as any });
    connect.on('connect', (res, socket) => (res.statusCode === 200 ? go(socket) : fail(new Error(`Proxy refused the connection (${res.statusCode})`))));
    connect.on('error', fail);
    connect.end();
  });
}

export async function lookupIp(relay?: string): Promise<IpInfo> {
  try {
    const j = await getJson('ipinfo.io', '/json', relay);
    const [latitude, longitude] = String(j.loc).split(',').map(Number);
    if (!j.ip || !j.timezone || Number.isNaN(latitude)) throw new Error('Incomplete IP data');
    return { ip: j.ip, country: j.country, city: j.city, timezone: j.timezone, latitude, longitude };
  } catch (first) {
    try {
      const j = await getJson('ipwho.is', '/', relay);
      if (!j.success) throw new Error(j.message);
      return { ip: j.ip, country: j.country_code, city: j.city, timezone: j.timezone.id, latitude: j.latitude, longitude: j.longitude };
    } catch { throw first; }
  }
}
