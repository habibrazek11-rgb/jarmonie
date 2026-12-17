import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { UTApi, UTFile } from 'uploadthing/server';
import { isNewerVersion, releasePayload, type AppRelease } from '@jarmonie/shared';
import { createPool } from '../src/db.js';
import { requireEnv } from '../src/config.js';

/**
 * Publie release/windows/Setup.exe : tous les postes le proposent ensuite avec le bouton « Mise à jour ».
 *   npm run publish:update -- --notes "Première nouveauté|Deuxième nouveauté"
 */
const { values } = parseArgs({ options: { notes: { type: 'string', default: '' } } });
const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const stop = (m: string): never => { console.error(m); process.exit(1); };

const bytes = readFileSync(at('../../../release/windows/Setup.exe'));
const build = JSON.parse(readFileSync(at('../../../release/windows/Setup.json'), 'utf8')) as { version: string; sha256: string; apiUrl: string };
const sha256 = createHash('sha256').update(bytes).digest('hex');
if (sha256 !== build.sha256) stop('Setup.exe ne correspond pas à Setup.json : relancez « npm run dist:online ».');
if (!build.apiUrl.startsWith('https://')) stop('Ce Setup est la version autonome (un seul poste) : lancez « npm run dist:online » avant de publier.');

const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, max: 1 });
const storage = new UTApi({ token: requireEnv('UPLOADTHING_TOKEN') });
try {
  const { rows: [row] } = await pool.query(`SELECT value FROM settings WHERE key = 'app_release'`);
  const old = row?.value as (AppRelease & { fileKey: string; previousKey: string | null }) | undefined;
  if (old && !isNewerVersion(build.version, old.version)) stop(`La version ${old.version} est déjà publiée : augmentez « version » dans apps/desktop/package.json puis reconstruisez.`);

  console.log(`Envoi de la version ${build.version} (${(bytes.length / 1048576).toFixed(0)} Mo)…`);
  const file = new UTFile([new Uint8Array(bytes)], `JarMonie-Setup-${build.version}.exe`, { type: 'application/octet-stream', customId: `jm-setup-${build.version}-${randomBytes(4).toString('hex')}` });
  const up = await storage.uploadFiles(file, { acl: 'public-read', contentDisposition: 'attachment' });
  if (up.error || !up.data) throw new Error(`Envoi refusé : ${up.error?.message}`);

  // Relu depuis Internet avant d'être proposé aux postes.
  const back = createHash('sha256').update(Buffer.from(await (await fetch(up.data.ufsUrl)).arrayBuffer())).digest('hex');
  if (back !== sha256) { await storage.deleteFiles(up.data.key); throw new Error('Le fichier en ligne est différent : publication annulée.'); }

  const r = { version: build.version, url: up.data.ufsUrl, size: bytes.length, sha256, notes: values.notes.split('|').map((x) => x.trim()).filter(Boolean).join('\n') };
  const signature = sign(null, Buffer.from(releasePayload(r)), createPrivateKey(readFileSync(at('../update-key.local.txt')))).toString('base64');
  const value = { ...r, signature, publishedAt: new Date().toISOString(), fileKey: up.data.key, previousKey: old?.fileKey ?? null };
  await pool.query(`INSERT INTO settings (key, value, updated_at) VALUES ('app_release', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(value)]);
  // La version précédente reste disponible (téléchargement en cours) ; celle d'avant est supprimée.
  if (old?.previousKey) await storage.deleteFiles(old.previousKey).catch((e) => console.warn('Ancien fichier non supprimé :', (e as Error).message));
  console.log(`✔ Version ${build.version} publiée : elle apparaît sur tous les postes.`);
} finally {
  await pool.end();
}
