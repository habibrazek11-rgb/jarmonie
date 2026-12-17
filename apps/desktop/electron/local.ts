import { app, dialog, net, protocol } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listAutoBackups, LOCAL_PHOTO_NAME, setAsideDatabase, startLocal, type LocalServer } from '../../api/src/local/index';

let server: LocalServer | null = null;
export const local = () => {
  if (!server) throw new Error('La base de la caisse n’est pas démarrée.');
  return server;
};
const dataDir = () => join(app.getPath('userData'), 'donnees');
const when = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' }).format(d);

/** À appeler avant app.ready. */
export function registerPhotoScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'jm-photo', privileges: { standard: true, secure: true } }]);
}

const start = () => startLocal({
  dir: dataDir(),
  migrationsDir: join(__dirname, 'migrations'),
  catalogDir: join(__dirname, 'catalogue'),
  // PGlite est livré à côté du programme : son module WebAssembly se charge depuis son propre dossier.
  createDb: (o) => (require(join(__dirname, 'pglite', 'index.cjs')) as typeof import('@electric-sql/pglite')).PGlite.create(o),
});

/** Démarre la base et l'API du poste. Renvoie l'adresse locale, ou null si l'utilisateur préfère quitter. */
export async function startLocalServer(): Promise<string | null> {
  try {
    server = await start();
  } catch (e) {
    console.error('[jarmonie] base locale :', e);
    const last = listAutoBackups(dataDir())[0];
    const hasData = existsSync(join(dataDir(), 'base'));
    const choice = dialog.showMessageBoxSync({
      type: 'error', title: "Jar'Monie Caisse", noLink: true,
      message: 'Les données de la caisse n’ont pas pu être ouvertes.',
      detail: `${last && hasData ? `Vous pouvez reprendre la dernière sauvegarde automatique, du ${when(last.at)}. Ce qui a été saisi après cette date ne sera pas repris. Les données actuelles sont mises de côté, pas supprimées.\n\n` : ''}Détail technique : ${(e as Error).message}`,
      buttons: last && hasData ? ['Quitter', 'Reprendre la sauvegarde'] : ['Quitter'], defaultId: 0, cancelId: 0,
    });
    if (choice !== 1 || !last) return null;
    try {
      setAsideDatabase(dataDir());
      server = await start();
      await server.restoreFrom(last.path);
    } catch (e2) {
      dialog.showErrorBox("Jar'Monie Caisse", `La sauvegarde n’a pas pu être reprise : ${(e2 as Error).message}`);
      return null;
    }
  }
  protocol.handle('jm-photo', (req) => {
    const name = new URL(req.url).pathname.slice(1);
    const file = join(local().photosDir, name);
    if (!LOCAL_PHOTO_NAME.test(name) || !existsSync(file)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  return server.url;
}

/** Repart de zéro : la base actuelle est sauvegardée puis mise de côté, jamais supprimée. Renvoie la nouvelle adresse. */
export async function startOver(): Promise<string> {
  await stopLocalServer();
  try {
    setAsideDatabase(dataDir(), 'ancienne');
  } finally {
    server = await start(); // en cas d'échec, la base actuelle est rouverte
  }
  return server.url;
}

export async function stopLocalServer() {
  const s = server;
  server = null;
  await s?.stop();
}

export const lastAutoBackup = () => listAutoBackups(dataDir())[0]?.at.toISOString() ?? null;
