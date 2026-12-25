import { readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, screen } from 'electron';
import { startApi } from './core/api';
import { Service } from './core/service';
import { defaultRoot } from './core/store';

const mac = process.platform === 'darwin';
app.setName('ProfileDock');
app.setAppUserModelId('local.profiledock');
app.setPath('userData', join(defaultRoot(), 'app'));
let win: BrowserWindow | null = null;
let service: Service;
let api: Server | undefined;
let apiError = '';
let quitting = false;

const METHODS = ['state', 'installBrowser', 'createProfile', 'bulkCreate', 'updateProfile', 'bulkUpdate', 'randomFingerprint', 'cloneProfile', 'trashProfiles', 'restoreProfiles', 'purgeProfiles', 'addGroup', 'renameGroup', 'launch', 'stop', 'importCookies', 'convertCookies', 'collectCookies', 'humanType', 'importProxies', 'updateProxy', 'deleteProxies', 'checkProxy', 'rotateProxy', 'addFromWebStore', 'updateExtension', 'removeExtension', 'backup', 'listBackups', 'restoreBackup', 'importCsv', 'startSync', 'stopSync', 'syncAction', 'updateSettings'] as const;

async function pick(title: string, props: ('openFile' | 'openDirectory' | 'multiSelections')[], extensions?: string[]) {
  const r = await dialog.showOpenDialog(win!, { title, properties: props, filters: extensions ? [{ name: title, extensions }] : undefined });
  return r.canceled ? [] : r.filePaths;
}
async function save(name: string, data: string | (() => Promise<string>)) {
  const r = await dialog.showSaveDialog(win!, { defaultPath: name.replace(/[/:]/g, '-') });
  if (r.canceled || !r.filePath) return false;
  writeFileSync(r.filePath, typeof data === 'string' ? data : await data(), { mode: 0o600 });
  return true;
}

// Anything touching files goes through a native dialog, so the window can never name a path itself.
const FILES: Record<string, (...a: any[]) => Promise<any>> = {
  openText: async (title: string) => { const [f] = await pick(title, ['openFile']); return f ? readFileSync(f, 'utf8') : null; },
  addExtensionFile: async () => { const [f] = await pick('Choose an extension folder, .crx or .zip', ['openFile', 'openDirectory']); return f ? service.addExtension(f) : null; },
  exportCookiesFile: (id: string, format: 'json' | 'netscape') => save(`${service.store.profile(id).name} cookies.${format === 'json' ? 'json' : 'txt'}`, () => service.exportCookies(id, format)),
  exportCsvFile: async (ids: string[]) => save('profiles.csv', service.exportCsv(ids)),
  exportProxiesFile: async () => save('proxies.txt', service.exportProxies()),
  exportProfileFile: async (id: string) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: `${service.store.profile(id).name.replace(/[/:]/g, '-')}.profiledock` });
    if (r.canceled || !r.filePath) return false;
    await service.exportProfile(id, r.filePath);
    return true;
  },
  importProfileFile: async () => { const files = await pick('Choose profile files', ['openFile', 'multiSelections'], ['profiledock']); for (const f of files) await service.importProfile(f); return files.length; },
  typeClipboard: async (id: string) => service.humanType(id, await clipboard.readText()),
  copy: async (text: string) => clipboard.writeText(text),
  info: async () => ({ root: service.store.root, cli: join(__dirname, 'cli.js'), apiRunning: !!api?.listening, apiError }),
};

async function applySettings() {
  const { theme, apiEnabled } = service.store.db.settings;
  nativeTheme.themeSource = theme;
  api?.closeAllConnections();
  api?.close();
  api = undefined;
  apiError = '';
  if (apiEnabled) try { api = await startApi(service); } catch (e: any) { apiError = e.code === 'EADDRINUSE' ? 'That port is already in use' : e.message; }
  push('changed');
}
const push = (kind: string, data?: unknown) => { if (win && !win.isDestroyed()) win.webContents.send('push', kind, data); };

function openWindow() {
  win = new BrowserWindow({ width: 1240, height: 800, minWidth: 900, minHeight: 560, ...(mac ? { titleBarStyle: 'hiddenInset' as const } : { autoHideMenuBar: true }), show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#17191c' : '#f5f6f7', webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win!.show());
  // Windows has no Dock to reopen the app from, so closing the window quits, after asking about running profiles.
  if (!mac) { win.removeMenu(); win.on('close', (e) => { if (!quitting) { e.preventDefault(); app.quit(); } }); }
  win.on('closed', () => { win = null; });
  win.loadFile(join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  try { service = new Service(); } catch (e: any) { dialog.showErrorBox('ProfileDock could not read its data', `${e.message}\n\n${defaultRoot()}`); app.exit(1); return; }
  const area = screen.getPrimaryDisplay().workAreaSize;
  service.screen = { width: area.width, height: area.height };
  let timer: NodeJS.Timeout | undefined;
  service.on('changed', () => { timer ??= setTimeout(() => { timer = undefined; push('changed'); }, 60); });
  service.on('warning', (m) => push('warning', m));
  service.on('settings', applySettings);
  ipcMain.handle('call', async (_e, method: string, args: any[]) => {
    try {
      if (Object.hasOwn(FILES, method)) return { ok: await FILES[method](...args) };
      if (!(METHODS as readonly string[]).includes(method)) throw new Error('Unknown action');
      return { ok: await (service as any)[method](...args) };
    } catch (e: any) { return { error: e.message }; }
  });
  await applySettings();
  openWindow();
  app.on('activate', () => { if (!win) openWindow(); });
  app.on('second-instance', () => { if (!win) openWindow(); if (win!.isMinimized()) win!.restore(); win!.focus(); });
});

app.on('window-all-closed', () => {}); // stay in the Dock so running profiles keep their settings
app.on('before-quit', (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  const n = service.running.size;
  if (n && service.store.db.settings.confirmExit && dialog.showMessageBoxSync({ message: `Quit and close ${n} running profile${n > 1 ? 's' : ''}?`, buttons: ['Quit', 'Cancel'], defaultId: 0, cancelId: 1 }) === 1) return;
  quitting = true;
  service.stopAll().catch(() => {}).finally(() => app.quit());
});
