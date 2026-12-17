import { app } from 'electron';
import { spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createWriteStream, mkdirSync, renameSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { join, sep } from 'node:path';
import { isNewerVersion, releasePayload, type AppRelease } from '@jarmonie/shared';

/** Clé publique du propriétaire. La clé privée (apps/api/update-key.local.txt) ne quitte pas son PC. */
const PUBLIC_KEY = (!app.isPackaged && process.env.JARMONIE_UPDATE_KEY) || 'MCowBQYDK2VwAyEAnexSFSgyHU2UsC0AoJdY4NMDNCp3vE0f+PE7Ve0L0Pk=';
const MAX_BYTES = 400 * 1024 * 1024;

/** Vérifie que la version annoncée vient bien du propriétaire. */
export function trusted(r: AppRelease): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    const local = !app.isPackaged && /^http:\/\/(localhost|127\.0\.0\.1):/.test(r.url);
    return /^\d+\.\d+\.\d+$/.test(r.version) && (local || r.url.startsWith('https://')) && r.size > 0 && r.size <= MAX_BYTES
      && verify(null, Buffer.from(releasePayload(r)), key, Buffer.from(r.signature, 'base64'));
  } catch {
    return false;
  }
}
export const isUpdate = (r: AppRelease) => isNewerVersion(r.version, app.getVersion());

/** Télécharge l'installateur et contrôle son contenu. Renvoie son emplacement. */
export async function download(r: AppRelease, onProgress: (received: number) => void): Promise<string> {
  const dir = join(app.getPath('temp'), 'jarmonie-mise-a-jour');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const part = join(dir, 'Setup.part');
  const file = join(dir, `JarMonie-Setup-${r.version}.exe`);
  const out = createWriteStream(part);
  const failed = once(out, 'error').then(([e]) => { throw e; });
  failed.catch(() => undefined);
  try {
    // Coupure : abandon si plus rien n'arrive pendant 60 s, quelle que soit la durée totale.
    const ctrl = new AbortController();
    let timer = setTimeout(() => ctrl.abort(), 60_000);
    const hash = createHash('sha256');
    let received = 0;
    try {
      const res = await fetch(r.url, { signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), 60_000);
        received += chunk.length;
        if (received > r.size) break;
        hash.update(chunk);
        if (!out.write(chunk)) await Promise.race([once(out, 'drain'), failed]);
        onProgress(received);
      }
    } catch (e) {
      console.error('[mise à jour]', e);
      throw new Error('Téléchargement interrompu : vérifiez la connexion Internet puis réessayez.');
    } finally {
      clearTimeout(timer);
    }
    out.end();
    await Promise.race([once(out, 'close'), failed]);
    if (received !== r.size || hash.digest('hex') !== r.sha256) throw new Error('Le fichier reçu est incomplet ou modifié : rien n’a été installé. Réessayez.');
    renameSync(part, file);
    return file;
  } catch (e) {
    out.destroy();
    throw e;
  }
}

/** Lance l'installateur ; l'application doit se fermer aussitôt après. Les données sont en ligne : rien à sauvegarder ici. */
export async function runInstaller(file: string): Promise<void> {
  // Installation habituelle (pour l'utilisateur) : sans question, puis l'application se rouvre.
  // Installation pour tout le PC ou dossier choisi : l'installateur s'affiche, Windows peut demander un accord.
  const usual = process.execPath.toLowerCase().startsWith(join(process.env.LOCALAPPDATA ?? '?', 'Programs').toLowerCase() + sep);
  const child = spawn(file, usual ? ['--updated', '/S', '--force-run'] : ['--updated', '--force-run'], { detached: true, stdio: 'ignore' });
  try {
    await Promise.race([once(child, 'spawn'), once(child, 'error').then(([e]) => { throw e; })]);
  } catch (e) {
    console.error('[mise à jour]', e);
    throw new Error('Windows a bloqué l’installation. Installez la nouvelle version avec Setup.exe.');
  }
  child.unref();
}
