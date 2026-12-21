import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPool, normalizeSslMode, type Pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { messagingFromEnv, type MessagingConfig } from '../src/messaging.js';
import { memoryStorage } from '../src/photos.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { openLocalPool } from '../src/local/database.js';

/** TEST_LOCAL=1 : mêmes tests sur la base embarquée de la version installée (sans Internet). */
export const LOCAL = process.env.TEST_LOCAL === '1';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const TEST_URL = process.env.TEST_DATABASE_URL && normalizeSslMode(process.env.TEST_DATABASE_URL);

export interface TestCtx {
  app: FastifyInstance;
  pool: Pool;
  schema: string;
  tokens: { admin: string; caissier: string };
  /** Stockage photo simulé (UploadThing n'est pas appelé par les tests). */
  photos: ReturnType<typeof memoryStorage>;
  /** Passe à true pour faire échouer le prochain envoi au stockage. */
  photoFailure: { next: boolean };
  /** Comptes d'envoi fictifs, jamais ceux du .env. */
  messaging: { config: MessagingConfig };
  cleanup: () => Promise<void>;
}

/** Crée un schéma isolé, applique les migrations et démarre l'API en mémoire. */
export async function setup(): Promise<TestCtx> {
  const schema = LOCAL ? 'public' : `jm_test_${randomBytes(4).toString('hex')}`;
  const localDir = LOCAL ? mkdtempSync(join(tmpdir(), 'jm-test-')) : null;
  let pool: Pool;
  if (localDir) pool = await openLocalPool(join(localDir, 'db'), (o) => PGlite.create(o));
  else {
    if (!TEST_URL) throw new Error('TEST_DATABASE_URL absent');
    const admin = new pg.Client({ connectionString: TEST_URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = createPool({ connectionString: TEST_URL, schema, max: 12 });
  }
  await migrate(pool, fileURLToPath(new URL('../migrations', import.meta.url)), () => undefined);
  const pw = await hashPassword('motdepasse');
  await pool.query(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES
     ('admin', 'Admin Test', $1, 'admin'), ('caisse1', 'Caissier Test', $1, 'caissier')`,
    [pw],
  );
  const photoFailure = { next: false };
  const photos = memoryStorage({ failNext: () => { const f = photoFailure.next; photoFailure.next = false; return f; } });
  const messaging = { config: messagingFromEnv({}) };
  const app = await buildApp({ messaging: () => messaging.config, pool, jwtSecret: randomBytes(32).toString('hex'), disableRateLimit: true, photoStorage: photos });
  const login = async (username: string) =>
    (await app.inject({ method: 'POST', url: '/auth/login', payload: { username, password: 'motdepasse' } })).json().token as string;
  const tokens = { admin: await login('admin'), caissier: await login('caisse1') };

  return {
    app, pool, schema, tokens, photos, photoFailure, messaging,
    cleanup: async () => {
      await app.close();
      await pool.end();
      if (localDir) return rmSync(localDir, { recursive: true, force: true, maxRetries: 5 });
      const c = new pg.Client({ connectionString: TEST_URL });
      await c.connect();
      await c.query(`DROP SCHEMA ${schema} CASCADE`);
      await c.end();
    },
  };
}

export function api(ctx: TestCtx, who: 'admin' | 'caissier') {
  const headers = { authorization: `Bearer ${ctx.tokens[who]}` };
  return {
    get: (url: string) => ctx.app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: unknown) => ctx.app.inject({ method: 'POST', url, headers, payload: payload as object }),
    put: (url: string, payload: unknown) => ctx.app.inject({ method: 'PUT', url, headers, payload: payload as object }),
    del: (url: string) => ctx.app.inject({ method: 'DELETE', url, headers }),
    upload: (bytes: Buffer, type = 'image/png') =>
      ctx.app.inject({ method: 'POST', url: '/photos', headers: { ...headers, 'content-type': type }, payload: bytes }),
  };
}

export const uuid = randomUUID;
