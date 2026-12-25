import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { Fingerprint } from './types';

/** Everything that differs between macOS and Windows. The arguments exist so tests can check either system from the other. */
type Env = Record<string, string | undefined>;
export const isWindows = process.platform === 'win32';

export function dataRoot(windows = isWindows, env: Env = process.env, home = homedir()) {
  return windows ? win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'ProfileDock') : posix.join(home, 'Library/Application Support/ProfileDock');
}

/** Where Google Chrome may be installed, for everyone or for this user only. */
export function chromePaths(windows = isWindows, env: Env = process.env, home = homedir()) {
  if (!windows) return ['/Applications', posix.join(home, 'Applications')].map((d) => posix.join(d, 'Google Chrome.app/Contents/MacOS/Google Chrome'));
  const dirs = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((d): d is string => !!d);
  return [...new Set(dirs)].map((d) => win32.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'));
}

/** On Windows `chrome.exe --version` opens a window, so read the version from the folder Chrome keeps beside it. */
export function windowsChromeVersion(names: string[]) {
  const found = names.filter((n) => /^\d+(\.\d+){3}$/.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  // While an update waits for a restart both versions are present, and chrome.exe is still the older one.
  return (names.includes('new_chrome.exe') ? found[0] : found.at(-1)) ?? '';
}
export const installedChromeVersion = (exe: string) => { const dir = win32.dirname(exe); return existsSync(dir) ? windowsChromeVersion(readdirSync(dir)) : ''; };

/** Both systems include bsdtar, which also opens zip files. */
export const tarPath = (windows = isWindows, env: Env = process.env) => (windows ? win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar');
export const sshAgent = () => process.env.SSH_AUTH_SOCK || (isWindows ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined);

export const hostOs: Fingerprint['os'] = isWindows ? 'windows' : 'mac';
