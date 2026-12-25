import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gpusFor } from './gpus';
import { dataRoot, hostOs } from './platform';
import type { Db, Fingerprint, Profile } from './types';

export const defaultRoot = () => process.env.PROFILEDOCK_HOME || dataRoot();

export function newFingerprint(os: Fingerprint['os'] = hostOs): Fingerprint {
  const gpus = gpusFor(os), [webglVendor, webglRenderer] = gpus[randomInt(gpus.length)];
  return {
    seed: randomInt(1, 2 ** 31), os, userAgent: '', language: 'en-US',
    timezoneMode: 'ip', timezone: '', geoMode: 'ip', latitude: 0, longitude: 0, webrtc: 'proxy',
    width: 0, height: 0, cores: [8, 10, 12][randomInt(3)], memory: 8,
    canvas: 'noise', audio: 'noise', webgl: 'noise',
    webglVendor, webglRenderer,
    maskMedia: true, videoInputs: 1, audioInputs: 1, audioOutputs: 1, maskFonts: true, dns: '',
  };
}

export function newProfile(p: Partial<Profile> = {}): Profile {
  return {
    name: 'New profile', group: '', tags: [], notes: '', pinned: false, proxyId: '', startUrls: [],
    restoreTabs: true, args: '', browserVersion: '', extensions: [], ...p,
    lastTabs: p.lastTabs ?? [], fp: { ...newFingerprint(p.fp?.os), ...p.fp },
    id: randomUUID(), createdAt: Date.now(), lastLaunch: 0, deletedAt: 0,
  };
}

export class Store {
  db: Db;
  readonly file: string;
  constructor(readonly root = defaultRoot()) {
    for (const d of ['', 'profiles', 'backups', 'extensions', 'browsers']) mkdirSync(join(root, d), { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    this.file = join(root, 'db.json');
    const base: Db = {
      profiles: [], proxies: [], groups: [], extensions: [],
      settings: {
        theme: 'system', apiEnabled: false, apiPort: 35100, apiToken: randomBytes(24).toString('hex'),
        backupsToKeep: 3, confirmExit: true, installedChrome: false,
        collectorUrls: ['https://www.wikipedia.org', 'https://www.bbc.com', 'https://www.imdb.com', 'https://www.weather.com', 'https://www.reddit.com'],
      },
    };
    // A corrupt file must stop startup: carrying on would overwrite every saved profile.
    const saved = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Db) : base;
    this.db = { ...base, ...saved, settings: { ...base.settings, ...saved.settings } };
    this.save();
  }
  save() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.db, null, 1), { mode: 0o600 });
    // On Windows a virus scanner can hold a new file open for a moment.
    for (let i = 0; ; i++) try { renameSync(tmp, this.file); return; } catch (e) { if (i >= 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
  profile(id: string): Profile {
    const p = this.db.profiles.find((x) => x.id === id);
    if (!p) throw new Error('Profile not found');
    return p;
  }
  dir(id: string) { return join(this.root, 'profiles', this.profile(id).id); }
  backupDir(id: string) { return join(this.root, 'backups', this.profile(id).id); }
}
