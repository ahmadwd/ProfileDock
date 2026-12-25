export interface Fingerprint {
  seed: number;
  os: 'mac' | 'windows' | 'linux';
  userAgent: string; // '' = match the installed browser
  language: string;
  timezoneMode: 'ip' | 'manual' | 'system';
  timezone: string;
  geoMode: 'ip' | 'manual' | 'prompt' | 'block';
  latitude: number;
  longitude: number;
  webrtc: 'proxy' | 'real' | 'off';
  width: number; // 0 = real screen
  height: number;
  cores: number; // 0 = real
  memory: number; // 0 = real
  canvas: 'noise' | 'off' | 'block';
  audio: 'noise' | 'off';
  webgl: 'noise' | 'off';
  webglVendor: string; // '' = real
  webglRenderer: string;
  maskMedia: boolean;
  videoInputs: number;
  audioInputs: number;
  audioOutputs: number;
  maskFonts: boolean;
  dns: string; // DNS-over-HTTPS template, '' = system
}
export interface Profile {
  id: string;
  name: string;
  group: string;
  tags: string[];
  notes: string;
  pinned: boolean;
  proxyId: string;
  startUrls: string[];
  restoreTabs: boolean;
  lastTabs: string[];
  args: string;
  browserVersion: string; // '' = installed Google Chrome, or newest Chrome for Testing
  extensions: string[];
  fp: Fingerprint;
  createdAt: number;
  lastLaunch: number;
  deletedAt: number;
}
export type ProxyType = 'http' | 'https' | 'socks5' | 'ssh';
export interface Proxy {
  id: string;
  name: string;
  group: string;
  type: ProxyType;
  host: string;
  port: number;
  username: string;
  password: string;
  rotateUrl: string;
  hostKey: string; // SSH host key fingerprint, remembered on first use
  lastCheck?: ProxyCheck;
}
export interface ProxyCheck { ok: boolean; at: number; ms: number; ip?: string; country?: string; city?: string; error?: string }
export interface Extension { id: string; name: string; version: string; dir: string; allProfiles: boolean }
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  apiEnabled: boolean;
  apiPort: number;
  apiToken: string;
  backupsToKeep: number;
  confirmExit: boolean;
  collectorUrls: string[];
  installedChrome: boolean;
}
export interface Db {
  profiles: Profile[];
  proxies: Proxy[];
  groups: string[];
  extensions: Extension[];
  settings: Settings;
}
export type RunState = 'starting' | 'running' | 'stopping';
export interface IpInfo { ip: string; country: string; city: string; timezone: string; latitude: number; longitude: number }
export interface Cookie {
  name: string; value: string; domain: string; path: string;
  expires?: number; httpOnly?: boolean; secure?: boolean; sameSite?: 'Strict' | 'Lax' | 'None';
}
