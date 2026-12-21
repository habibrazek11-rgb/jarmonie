import { buildApp } from './app.js';
import { createPool } from './db.js';
import { requireEnv } from './config.js';
import { fileURLToPath } from 'node:url';
import { pendingMigrations } from './migrate.js';
import { messagingFromEnv, readyChannels } from './messaging.js';
import { cleanupPhotos, storageFromEnv } from './photos.js';

// DATABASE_SCHEMA (facultatif) : schéma isolé pour une démo ou une recette, via la connexion directe Neon.
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, queryTimeoutMs: 12_000 });
// Photos produits : UPLOADTHING_TOKEN (secret serveur). Absent : l'envoi de photos est désactivé.
const photoStorage = storageFromEnv();
const app = await buildApp({
  pool,
  jwtSecret: requireEnv('JWT_SECRET'),
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  photoStorage,
  messaging: () => messagingFromEnv(),
  compress: true,
});
if (photoStorage) app.log.info(`Photos produits : stockage ${photoStorage.name}`);
else app.log.warn('Photos produits désactivées : UPLOADTHING_TOKEN absent');

const oneClick = readyChannels(messagingFromEnv());
app.log.info(`Messages du Club en un clic : email ${oneClick.email ? 'oui' : 'non'}, SMS ${oneClick.sms ? 'oui' : 'non'}`);
if (process.env.GMAIL_SCRIPT_URL?.trim() && !oneClick.email) app.log.warn('GMAIL_SCRIPT_URL incorrect : l’adresse doit commencer par https://script.google.com/ et finir par /exec');
if (!oneClick.sms && (process.env.BREVO_API_KEY?.trim() || process.env.BREVO_SMS_SENDER?.trim())) app.log.warn('SMS désactivé : il faut BREVO_API_KEY et BREVO_SMS_SENDER (3 à 11 lettres ou chiffres, sans espace ni accent)');

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
await app.listen({ port, host });

// Programme plus récent que la base : signalé clairement (le dossier est absent de la version compilée sur certains hébergements).
pendingMigrations(pool, fileURLToPath(new URL('../migrations', import.meta.url)))
  .then((p) => { if (p.length) app.log.error(`Base à mettre à jour (npm run db:migrate) : ${p.join(', ')}`); }, () => undefined);

// Nettoyage des photos : file de suppression et téléversements abandonnés chaque heure,
// fichiers orphelins (envoyés mais jamais enregistrés) une fois par jour.
let photoRuns = 0;
const photoCleanup = photoStorage && setInterval(() => {
  cleanupPhotos(pool, photoStorage, { orphans: photoRuns++ % 24 === 0 })
    .then((r) => { if (r.abandoned || r.deleted || r.failed || r.orphans) app.log.info({ photos: r }, 'nettoyage des photos'); })
    .catch((e) => app.log.warn({ err: e }, 'nettoyage des photos impossible'));
}, 3600_000);
photoCleanup && photoCleanup.unref();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
