import type { Fingerprint } from './types';

/** Runs inside web pages and workers. Must stay self-contained: it is sent as source text. */
function mask(fp: Fingerprint, at: { latitude: number; longitude: number } | null) {
  const g = globalThis as any;
  const hash = (n: number) => { let h = (n ^ fp.seed) | 0; h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); return (h ^ (h >>> 16)) >>> 0; };
  // A Proxy around the native function keeps its name, length and "[native code]" text.
  const wrap = (proto: any, name: string, apply: (orig: any, self: any, args: any[]) => any) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (d && typeof d.value === 'function') Object.defineProperty(proto, name, { ...d, value: new Proxy(d.value, { apply }) });
  };
  const getter = (proto: any, name: string, value: any) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (d?.get) Object.defineProperty(proto, name, { ...d, get: new Proxy(d.get, { apply: (o, self, a) => { Reflect.apply(o, self, a); return value; } }) });
  };

  const nav = (g.Navigator ?? g.WorkerNavigator)?.prototype;
  if (fp.cores) getter(nav, 'hardwareConcurrency', fp.cores);
  if (fp.memory) getter(nav, 'deviceMemory', fp.memory);
  if (g.Screen && fp.width && fp.height) {
    getter(g.Screen.prototype, 'width', fp.width);
    getter(g.Screen.prototype, 'height', fp.height);
    getter(g.Screen.prototype, 'availWidth', fp.width);
    getter(g.Screen.prototype, 'availHeight', fp.height - (fp.os === 'windows' ? 48 : 25));
  }

  const noise = (px: Uint8ClampedArray | Uint8Array) => {
    for (let i = hash(1) % 61; i * 4 + 3 < px.length; i += 61 + (hash(i) % 37)) if (px[i * 4 + 3] === 255) px[i * 4 + (hash(i) % 3)] ^= 1;
  };
  const nativeGet = g.CanvasRenderingContext2D?.prototype.getImageData;
  const nativeOffGet = g.OffscreenCanvasRenderingContext2D?.prototype.getImageData;
  if (fp.canvas !== 'off' || fp.webgl === 'noise') {
    const is2d = new WeakMap<object, boolean>();
    for (const C of [g.HTMLCanvasElement, g.OffscreenCanvas]) if (C) wrap(C.prototype, 'getContext', (o, self, a) => {
      const c = Reflect.apply(o, self, a);
      if (c) is2d.set(self, a[0] === '2d');
      return c;
    });
    const mode = (c: any) => (is2d.get(c) === false ? fp.webgl : fp.canvas);
    const copy = (c: any) => {
      if (!c.width || !c.height || mode(c) === 'off') return c;
      try {
        const off = !g.document || (g.OffscreenCanvas && c instanceof g.OffscreenCanvas);
        const t: any = off ? new g.OffscreenCanvas(c.width, c.height) : g.document.createElement('canvas');
        t.width = c.width; t.height = c.height;
        const x = t.getContext('2d');
        if (mode(c) === 'block') return t;
        x.drawImage(c, 0, 0);
        const d: any = Reflect.apply(off ? nativeOffGet : nativeGet, x, [0, 0, c.width, c.height]);
        noise(d.data);
        x.putImageData(d, 0, 0);
        return t;
      } catch { return c; }
    };
    for (const [C, m] of [[g.HTMLCanvasElement, 'toDataURL'], [g.HTMLCanvasElement, 'toBlob'], [g.OffscreenCanvas, 'convertToBlob']] as const)
      if (C) wrap(C.prototype, m, (o, self, a) => Reflect.apply(o, self instanceof C ? copy(self) : self, a));
  }
  if (fp.canvas !== 'off') for (const C of [g.CanvasRenderingContext2D, g.OffscreenCanvasRenderingContext2D])
    if (C) wrap(C.prototype, 'getImageData', (o, self, a) => { const d: any = Reflect.apply(o, self, a); if (fp.canvas === 'block') d.data.fill(0); else noise(d.data); return d; });

  for (const C of [g.WebGLRenderingContext, g.WebGL2RenderingContext]) if (C) {
    wrap(C.prototype, 'getParameter', (o, self, a) => {
      const v = Reflect.apply(o, self, a);
      if (v && a[0] === 37445 && fp.webglVendor) return fp.webglVendor;
      if (v && a[0] === 37446 && fp.webglRenderer) return fp.webglRenderer;
      return v;
    });
    if (fp.webgl === 'noise') wrap(C.prototype, 'readPixels', (o, self, a) => { const r = Reflect.apply(o, self, a); if (a[6] instanceof Uint8Array) noise(a[6]); return r; });
  }

  if (fp.audio === 'noise') {
    const done = new WeakSet<object>();
    const shift = 1 + ((hash(7) % 1000) - 500) * 1e-9;
    wrap(g.AudioBuffer?.prototype, 'getChannelData', (o, self, a) => {
      const d: Float32Array = Reflect.apply(o, self, a);
      if (!done.has(d)) { done.add(d); for (let i = hash(3) % 53; i < d.length; i += 53) d[i] = d[i] * shift + (d[i] ? 6e-8 * (hash(i) % 3) : 0); }
      return d;
    });
    wrap(g.AnalyserNode?.prototype, 'getFloatFrequencyData', (o, self, a) => { Reflect.apply(o, self, a); for (let i = 0; i < a[0].length; i += 17) a[0][i] *= shift; });
  }

  if (fp.maskMedia && g.MediaDevices) wrap(g.MediaDevices.prototype, 'enumerateDevices', async (o, self, a) => {
    const real: any[] = await Reflect.apply(o, self, a);
    if (real.some((d) => d.label)) return real; // the site was given camera or microphone access
    const make = (kind: string, n: number) => Array.from({ length: n }, () => {
      const P = kind === 'audiooutput' ? g.MediaDeviceInfo : g.InputDeviceInfo ?? g.MediaDeviceInfo;
      const d = Object.create(P.prototype);
      for (const [k, v] of Object.entries({ deviceId: '', groupId: '', label: '', kind })) Object.defineProperty(d, k, { value: v, enumerable: true });
      return d;
    });
    return [...make('audioinput', fp.audioInputs), ...make('videoinput', fp.videoInputs), ...make('audiooutput', fp.audioOutputs)];
  });

  if (fp.maskFonts) {
    const common = /arial|helvetica|times|courier|georgia|verdana|trebuchet|impact|serif|monospace|system-ui|menlo|monaco|palatino|tahoma/i;
    wrap(g.FontFaceSet?.prototype, 'check', (o, self, a) => (common.test(String(a[0])) || [...self].length ? Reflect.apply(o, self, a) : false));
    if (g.queryLocalFonts) wrap(g, 'queryLocalFonts', async () => []);
  }

  // The browser itself is always refused the real location, so a page this script somehow misses gets an error, not the truth.
  if (at) {
    const allowed = () => g.isSecureContext && (g.document?.featurePolicy?.allowsFeature('geolocation') ?? true);
    const fake = new WeakMap<object, any>();
    const answer = (proto: any, name: string) => {
      const d = proto && Object.getOwnPropertyDescriptor(proto, name);
      if (d?.get) Object.defineProperty(proto, name, { ...d, get: new Proxy(d.get, { apply: (o, self, a) => { const v = fake.get(self); return v && name in v ? v[name] : Reflect.apply(o, self, a); } }) });
    };
    const P = g.GeolocationPosition?.prototype, C = g.GeolocationCoordinates?.prototype;
    for (const k of ['coords', 'timestamp']) answer(P, k);
    for (const k of ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed']) answer(C, k);
    for (const proto of [P, C]) wrap(proto, 'toJSON', (o, self, a) => { const v = fake.get(self); return v ? { ...v, ...(v.coords ? { coords: v.coords.toJSON() } : {}) } : Reflect.apply(o, self, a); });
    const position = () => {
      const coords = Object.create(C), pos = Object.create(P);
      fake.set(coords, { accuracy: 50, latitude: at.latitude, longitude: at.longitude, altitude: null, altitudeAccuracy: null, heading: null, speed: null });
      fake.set(pos, { timestamp: Date.now(), coords });
      return pos;
    };
    const watches = new Set<number>();
    let last = 0;
    const later = (f: any, still = () => true) => setTimeout(() => { if (still()) f(position()); }, 40 + (hash(9) % 120));
    const G = g.Geolocation?.prototype;
    wrap(G, 'getCurrentPosition', (o, self, a) => { if (typeof a[0] !== 'function' || !allowed()) return Reflect.apply(o, self, a); later(a[0]); });
    wrap(G, 'watchPosition', (o, self, a) => { if (typeof a[0] !== 'function' || !allowed()) return Reflect.apply(o, self, a); const id = ++last; watches.add(id); later(a[0], () => watches.has(id)); return id; });
    wrap(G, 'clearWatch', (o, self, a) => { if (!watches.delete(a[0])) Reflect.apply(o, self, a); });
    answer(g.PermissionStatus?.prototype, 'state');
    wrap(g.Permissions?.prototype, 'query', async (o, self, a) => { const r: any = await Reflect.apply(o, self, a); if (a[0]?.name === 'geolocation' && allowed()) fake.set(r, { state: 'granted' }); return r; });
  }

  if (fp.webrtc === 'off') for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) delete g[k];
}

export const injectSource = (fp: Fingerprint, at?: { latitude: number; longitude: number }) => `(${mask.toString()})(${JSON.stringify(fp)}, ${JSON.stringify(at ? { latitude: at.latitude, longitude: at.longitude } : null)});`;
