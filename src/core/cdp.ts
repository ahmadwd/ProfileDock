import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

/** Minimal Chrome DevTools Protocol client (flattened sessions). Emits 'event' (method, params, sessionId) and 'close'. */
export class Cdp extends EventEmitter {
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(private ws: WebSocket) {
    super();
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (!m.id) { this.emit('event', m.method, m.params, m.sessionId); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Browser closed')); }
      this.pending.clear();
      this.emit('close');
    });
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
      ws.once('open', () => resolve(new Cdp(ws)));
      ws.once('error', reject);
    });
  }
  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Browser closed'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  close() { this.ws.close(); }
}
