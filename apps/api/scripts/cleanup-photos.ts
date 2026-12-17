// Nettoyage manuel des photos UploadThing : npm run photos:cleanup -w @jarmonie/api
// Supprime les photos remplacées ou retirées, les téléversements abandonnés (> 24 h)
// et les fichiers Jar'Monie présents sur UploadThing mais inconnus de la base.
import { createPool } from '../src/db.js';
import { requireEnv } from '../src/config.js';
import { cleanupPhotos, storageFromEnv } from '../src/photos.js';

const storage = storageFromEnv();
if (!storage) {
  console.error('UPLOADTHING_TOKEN absent : rien à nettoyer.');
  process.exit(1);
}
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined });
try {
  const r = await cleanupPhotos(pool, storage, { orphans: true });
  console.log(`Abandonnées : ${r.abandoned} · orphelines : ${r.orphans} · supprimées : ${r.deleted} · échecs : ${r.failed}`);
  if (r.failed) process.exitCode = 1;
} finally {
  await pool.end();
}
