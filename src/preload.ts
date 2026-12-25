import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('dock', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('call', method, args),
  on: (f: (kind: string, data: unknown) => void) => { ipcRenderer.on('push', (_e, kind, data) => f(kind, data)); },
});
