import { contextBridge, ipcRenderer } from 'electron';

/** Surface minimale exposée au renderer : aucune API Node, aucun jeton, aucun identifiant de base. */
contextBridge.exposeInMainWorld('jarmonie', {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (patch: Record<string, unknown>) => ipcRenderer.invoke('config:set', patch),
  },
  api: {
    request: (method: string, path: string, body?: unknown) => ipcRenderer.invoke('api:request', method, path, body),
  },
  photos: {
    upload: (requestId: string, bytes: Uint8Array, type: string) => ipcRenderer.invoke('photos:upload', requestId, bytes, type),
    onProgress: (cb: (p: { requestId: string; sent: number; total: number }) => void) => {
      const listener = (_e: unknown, p: { requestId: string; sent: number; total: number }) => cb(p);
      ipcRenderer.on('photos:progress', listener);
      return () => { ipcRenderer.removeListener('photos:progress', listener); };
    },
  },
  auth: {
    login: (username: string, password: string) => ipcRenderer.invoke('auth:login', username, password),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  /** Version autonome uniquement (base sur ce poste). */
  local: {
    createOwner: (input: unknown) => ipcRenderer.invoke('local:createOwner', input),
    backup: () => ipcRenderer.invoke('local:backup'),
    restore: () => ipcRenderer.invoke('local:restore'),
    canStartOver: () => ipcRenderer.invoke('local:canStartOver'),
    startOver: () => ipcRenderer.invoke('local:startOver'),
    lastAutoBackup: () => ipcRenderer.invoke('local:lastAutoBackup'),
  },
  report: {
    save: (doc: unknown, format: string, shop: unknown, madeBy: string) => ipcRenderer.invoke('report:save', doc, format, shop, madeBy),
  },
  messages: {
    open: (link: string) => ipcRenderer.invoke('messages:open', link),
    copy: (text: string) => ipcRenderer.invoke('messages:copy', text),
  },
  printer: {
    list: () => ipcRenderer.invoke('printers:list'),
    printTicket: (sale: unknown, shop: unknown, reprint: boolean) => ipcRenderer.invoke('print:ticket', sale, shop, reprint),
    printCashReport: (report: unknown, shop: unknown) => ipcRenderer.invoke('print:cashReport', report, shop),
  },
});
