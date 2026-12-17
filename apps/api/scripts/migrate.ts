import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { requireEnv } from '../src/config.js';

// Fonctionne depuis les sources (scripts/) comme depuis le build (dist/scripts/).
const here = dirname(fileURLToPath(import.meta.url));
const dir = [join(here, '../migrations'), join(here, '../../migrations')].find(existsSync)!;

const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, max: 1 });
try {
  const applied = await migrate(pool, dir);
  console.log(applied.length ? `✔ ${applied.length} migration(s) appliquée(s).` : '✔ Rien à faire.');
} finally {
  await pool.end();
}
