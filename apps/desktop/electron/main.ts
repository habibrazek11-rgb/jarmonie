import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { loadConfig, saveConfig, validateApiUrl, type LocalConfig } from './config';
import { printCashReport, printTicket, listPrinters } from './print';
import type { AppRelease, CashReport, Sale, ShopSettings } from '@jarmonie/shared';
import { download, isUpdate, runInstaller, trusted } from './update';

/** Version autonome (Setup.exe livré) : base et API dans l'application, sans Internet. Fixé à la compilation. */
declare const __LOCAL_MODE__: boolean;
const loadLocal = () => import('./local');
let localApi: Awaited<ReturnType<typeof loadLocal>> | null = null;

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
let win: BrowserWindow | null = null;
let config: LocalConfig;
/** Jeton de session conservé uniquement dans le processus principal (jamais exposé au renderer). */
let token: string | null = null;

const REQUEST_TIMEOUT_MS = 15_000;

type ApiResult =
  | { ok: true; status: number; data: unknown }
  | { ok: false; kind: 'network' | 'http' | 'config'; status?: number; error: { code: string; message: string; details?: unknown } };

async function apiRequest(method: string, path: string, body?: unknown): Promise<ApiResult> {
  if (!config.apiUrl) return { ok: false, kind: 'config', error: { code: 'NO_SERVER', message: 'Adresse du serveur non configurée.' } };
  if (!/^\/[A-Za-z0-9/_\-.?=&%:]*$/.test(path) || path.includes('..')) {
    return { ok: false, kind: 'config', error: { code: 'BAD_PATH', message: 'Chemin de requête refusé.' } };
  }
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) {
    return { ok: false, kind: 'config', error: { code: 'BAD_METHOD', message: 'Méthode refusée.' } };
  }
  let res: Response;
  try {
    res = await fetch(config.apiUrl + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = (e as Error).name === 'TimeoutError';
    return {
      ok: false, kind: 'network',
      error: { code: timeout ? 'TIMEOUT' : 'NETWORK', message: timeout ? 'Le serveur ne répond pas (délai dépassé).' : 'Connexion au serveur impossible.' },
    };
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* réponse vide ou non JSON */
  }
  if (res.ok) {
    // Clôture de caisse : moment naturel pour une sauvegarde automatique.
    if (localApi && method === 'POST' && path === '/cash/close') void localApi.local().autoBackup().catch((e) => console.error('[sauvegarde]', e));
    return { ok: true, status: res.status, data };
  }
  if (res.status === 401 && !path.startsWith('/auth/login')) token = null;
  return {
    ok: false, kind: res.status >= 502 && res.status <= 504 ? 'network' : 'http', status: res.status,
    error: data?.error ?? { code: 'HTTP_' + res.status, message: `Erreur serveur (${res.status}).` },
  };
}

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Envoie une photo produit à l'API (qui seule détient le jeton UploadThing), en flux, avec progression.
 * Le renderer ne transmet que les octets du fichier choisi par l'utilisateur ; l'adresse et le jeton restent ici.
 */
async function uploadPhoto(sender: Electron.WebContents, requestId: string, bytes: Uint8Array, type: string): Promise<ApiResult> {
  if (!config.apiUrl) return { ok: false, kind: 'config', error: { code: 'NO_SERVER', message: 'Adresse du serveur non configurée.' } };
  if (!(bytes instanceof Uint8Array) || !PHOTO_TYPES.includes(type)) {
    return { ok: false, kind: 'http', error: { code: 'VALIDATION', message: 'Format non pris en charge : utilisez une image JPEG, PNG ou WebP.' } };
  }
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, kind: 'http', error: { code: 'VALIDATION', message: 'Photo trop lourde : 5 Mo maximum.' } };
  const total = bytes.byteLength;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent >= total) { ctrl.close(); return; }
      const end = Math.min(sent + 32 * 1024, total);
      ctrl.enqueue(bytes.subarray(sent, end));
      sent = end;
      if (!sender.isDestroyed()) sender.send('photos:progress', { requestId, sent, total });
    },
  });
  let res: Response;
  try {
    res = await fetch(config.apiUrl + '/photos', {
      method: 'POST',
      headers: { 'content-type': type, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body, duplex: 'half', signal: AbortSignal.timeout(90_000),
    } as RequestInit & { duplex: 'half' });
  } catch (e) {
    const timeout = (e as Error).name === 'TimeoutError';
    return { ok: false, kind: 'network', error: { code: 'NETWORK', message: timeout ? 'Envoi de la photo trop long : vérifiez la connexion et réessayez.' : 'Connexion au serveur impossible : photo non envoyée.' } };
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* réponse vide */ }
  if (res.ok) return { ok: true, status: res.status, data };
  if (res.status === 401) token = null;
  return { ok: false, kind: 'http', status: res.status, error: data?.error ?? { code: 'HTTP_' + res.status, message: `Envoi refusé par le serveur (${res.status}).` } };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1180,
    minHeight: 700,
    show: false,
    backgroundColor: '#FAF8F2',
    title: "Jar'Monie Caisse",
    icon: join(__dirname, '../build/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => {
    win?.maximize();
    win?.show();
  });
  // Résilience : si le moteur d'affichage s'arrête, on le relance (le panier en attente reste en localStorage).
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[jarmonie] renderer arrêté :', details.reason, details.exitCode);
    if (details.reason !== 'clean-exit' && details.reason !== 'killed') setTimeout(() => win?.webContents.reload(), 500);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault();
  });
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(join(__dirname, '../dist/index.html'));
}

// Dossier de données, à fixer avant le verrou d'instance unique (qui en dépend).
// Tests automatisés : dossier isolé. Développement : dossier à part, sinon l'application installée sur le même PC
// s'effacerait devant la fenêtre de développement et montrerait sa page de connexion.
if (!app.isPackaged) {
  if (process.env.JARMONIE_USER_DATA) app.setPath('userData', process.env.JARMONIE_USER_DATA);
  else if (DEV_URL) app.setPath('userData', join(app.getPath('appData'), "Jar'Monie Caisse (dev)"));
}
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.setAppUserModelId('tn.jarmonie.caisse');

/** Le module local doit déclarer son schéma d'URL avant que l'application soit prête. */
const localReady = __LOCAL_MODE__ ? loadLocal().then((m) => { m.registerPhotoScheme(); return m; }) : null;

const publicConfig = async () => ({
  ...config, appVersion: app.getVersion(), local: !!localApi, needsOwner: localApi ? await localApi.local().needsOwner() : false,
});

const BACKUP_FILTER = [{ name: "Sauvegarde Jar'Monie", extensions: ['jmsauv'] }];
type LocalResult = { ok: true; message?: string } | { ok: false; error: string; canceled?: boolean };

/** Sauvegarde et restauration : réservées à l'administrateur connecté (contrôlé par l'API), sauf sur un poste encore vide. */
async function requireOwnerOrEmpty(allowEmpty: boolean) {
  if (allowEmpty && (await localApi!.local().needsOwner())) return;
  const r = await apiRequest('GET', '/users');
  if (!r.ok) throw new Error('Action réservée à un administrateur connecté.');
}

function registerLocalHandlers() {
  const handle = (channel: string, fn: (arg: unknown) => Promise<LocalResult>) =>
    ipcMain.handle(channel, async (_e, arg: unknown): Promise<LocalResult> => {
      try {
        return await fn(arg);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    });
  handle('local:createOwner', async (input) => { await localApi!.local().createOwner(input); return { ok: true }; });
  handle('local:backup', async () => {
    await requireOwnerOrEmpty(false);
    const day = new Date().toLocaleDateString('fr-CA');
    const r = await dialog.showSaveDialog(win!, { title: 'Enregistrer la sauvegarde (clé USB conseillée)', defaultPath: `JarMonie-${day}.jmsauv`, filters: BACKUP_FILTER });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true, error: '' };
    await localApi!.local().backupTo(r.filePath);
    return { ok: true, message: r.filePath };
  });
  handle('local:restore', async () => {
    await requireOwnerOrEmpty(true);
    const empty = await localApi!.local().needsOwner();
    const r = await dialog.showOpenDialog(win!, { title: 'Choisir une sauvegarde', filters: BACKUP_FILTER, properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true, error: '' };
    if (!empty) {
      const c = await dialog.showMessageBox(win!, {
        type: 'warning', noLink: true, title: 'Restaurer une sauvegarde', message: 'Remplacer toutes les données actuelles ?',
        detail: 'Ventes, stocks, produits et comptes seront ceux de la sauvegarde. Tout ce qui a été saisi depuis disparaîtra de la caisse.',
        buttons: ['Annuler', 'Remplacer les données'], defaultId: 0, cancelId: 0,
      });
      if (c.response !== 1) return { ok: false, canceled: true, error: '' };
    }
    await localApi!.local().restoreFrom(r.filePaths[0]);
    token = null;
    return { ok: true };
  });
  ipcMain.handle('local:canStartOver', () => localApi!.local().canStartOver());
  handle('local:startOver', async () => {
    if (!(await localApi!.local().canStartOver())) return { ok: false, error: 'Cette caisse contient déjà des ventes : connectez-vous avec un compte existant.' };
    const c = await dialog.showMessageBox(win!, {
      type: 'warning', noLink: true, title: 'Nouvelle installation', message: 'Créer un nouveau compte administrateur ?',
      detail: 'La caisse repart de zéro avec le catalogue livré. Les comptes, les prix et les stocks saisis sur ce poste sont mis de côté : une sauvegarde est faite avant.',
      buttons: ['Annuler', 'Repartir de zéro'], defaultId: 0, cancelId: 0,
    });
    if (c.response !== 1) return { ok: false, canceled: true, error: '' };
    token = null;
    config = { ...config, apiUrl: await localApi!.startOver() };
    return { ok: true };
  });
  ipcMain.handle('local:lastAutoBackup', () => localApi!.lastAutoBackup());
}

app.whenReady().then(async () => {
  if (!single) return;
  config = loadConfig();
  if (localReady) {
    const m = await localReady;
    const url = await m.startLocalServer();
    if (!url) { app.exit(1); return; }
    localApi = m;
    config = { ...config, apiUrl: url };
    registerLocalHandlers();
  }
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  if (!DEV_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; img-src 'self' data: https: jm-photo:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
          ],
        },
      });
    });
  }

  ipcMain.handle('config:get', publicConfig);
  ipcMain.handle('config:set', (_e, patch: Partial<LocalConfig>) => {
    const next = { ...config };
    if (typeof patch.apiUrl === 'string' && !localApi) {
      const url = validateApiUrl(patch.apiUrl);
      if (url !== config.apiUrl) token = null;
      next.apiUrl = url;
    }
    if (typeof patch.printerName === 'string') next.printerName = patch.printerName.slice(0, 200);
    if (typeof patch.silentPrint === 'boolean') next.silentPrint = patch.silentPrint;
    if (typeof patch.printLogo === 'boolean') next.printLogo = patch.printLogo;
    config = next;
    saveConfig(config);
    return publicConfig();
  });
  ipcMain.handle('api:request', (_e, method: string, path: string, body?: unknown) => apiRequest(method, path, body));
  ipcMain.handle('photos:upload', (e, requestId: string, bytes: Uint8Array, type: string) => uploadPhoto(e.sender, String(requestId), bytes, String(type)));
  ipcMain.handle('auth:login', async (_e, username: string, password: string) => {
    token = null;
    // Le nom du poste permet à l'administrateur d'identifier chaque session ouverte.
    const station = hostname().slice(0, 80);
    const r = await apiRequest('POST', '/auth/login', { username: String(username), password: String(password), station });
    if (r.ok) {
      const data = r.data as { token: string; user: unknown; session: unknown; start?: unknown };
      token = data.token;
      return { ok: true, status: r.status, data: { user: data.user, session: data.session, start: data.start ?? null } };
    }
    return r;
  });
  ipcMain.handle('auth:logout', async () => {
    // Ferme la session côté serveur (le jeton devient inutilisable), puis l'oublie localement.
    if (token) await apiRequest('POST', '/auth/logout', {}).catch(() => undefined);
    token = null;
  });
  // Mise à jour de l'application : l'adresse du fichier vient du serveur et de sa signature, jamais du renderer.
  const latestRelease = async (): Promise<{ ok: true; release: AppRelease | null } | { ok: false; error: string }> => {
    const r = await apiRequest('GET', '/app/latest');
    if (!r.ok) return r.status === 404 ? { ok: true, release: null } : { ok: false, error: r.error.message };
    const release = (r.data as { release: AppRelease | null }).release;
    if (!release || !isUpdate(release)) return { ok: true, release: null };
    return trusted(release) ? { ok: true, release } : { ok: false, error: 'La nouvelle version n’est pas signée par le propriétaire : elle ne sera pas installée.' };
  };
  let updating = false;
  ipcMain.handle('update:check', async () => {
    const r = await latestRelease();
    return r.ok ? { ok: true, release: r.release && { version: r.release.version, notes: r.release.notes, size: r.release.size } } : r;
  });
  ipcMain.handle('update:install', async (e) => {
    if (updating) return { ok: false, error: 'Mise à jour déjà en cours.' };
    if (localApi || (!app.isPackaged && !process.env.JARMONIE_UPDATE_KEY)) return { ok: false, error: 'La mise à jour s’installe depuis l’application installée avec Setup.exe.' };
    updating = true;
    try {
      const r = await latestRelease();
      if (!r.ok) return r;
      if (!r.release) return { ok: false, error: 'L’application est déjà à jour.' };
      const { size } = r.release;
      let shown = -1;
      const file = await download(r.release, (n) => {
        const pct = Math.floor((n / size) * 100);
        if (pct !== shown && !e.sender.isDestroyed()) e.sender.send('update:progress', (shown = pct));
      });
      if (app.isPackaged) {
        await runInstaller(file);
        if (token) await Promise.race([apiRequest('POST', '/auth/logout', {}).catch(() => undefined), new Promise((x) => setTimeout(x, 2_000))]);
        setTimeout(() => app.quit(), 300);
      }
      return { ok: true, message: app.isPackaged ? undefined : file };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      updating = false;
    }
  });
  ipcMain.handle('printers:list', () => (win ? listPrinters(win) : []));
  ipcMain.handle('print:ticket', (_e, sale: Sale, shop: ShopSettings, reprint: boolean) =>
    printTicket(sale, shop, { reprint: !!reprint, deviceName: config.printerName, silent: config.silentPrint, logo: config.printLogo }),
  );
  ipcMain.handle('print:cashReport', (_e, report: CashReport, shop: ShopSettings) =>
    printCashReport(report, shop, { deviceName: config.printerName, silent: config.silentPrint, logo: config.printLogo }),
  );

  createWindow();
});

app.on('window-all-closed', () => app.quit());

// Version autonome : fermer proprement la base (avec une dernière sauvegarde) avant de quitter.
let stopped = false;
app.on('will-quit', (e) => {
  if (!localApi || stopped) return;
  e.preventDefault();
  stopped = true;
  const limit = new Promise((r) => setTimeout(r, 15_000));
  void Promise.race([localApi.stopLocalServer().catch((err) => console.error('[jarmonie] arrêt :', err)), limit]).finally(() => app.exit(0));
});
