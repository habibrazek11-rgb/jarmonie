import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { createPool } from '../src/db.js';
import { requireEnv } from '../src/config.js';
import { hashPassword } from '../src/auth.js';

/**
 * Crée (ou réinitialise) un compte.
 *   npm run user:create -- --username admin --name "Administrateur" --role admin
 * Mot de passe : variable NEW_USER_PASSWORD, sinon généré et affiché une seule fois.
 */
const { values } = parseArgs({
  options: {
    username: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', default: 'caissier' },
    reset: { type: 'boolean', default: false },
  },
});
if (!values.username || !/^[A-Za-z0-9._-]{3,32}$/.test(values.username)) {
  console.error('--username requis (3 à 32 caractères : lettres sans accent, chiffres, . _ -)');
  process.exit(1);
}
if (values.role !== 'admin' && values.role !== 'caissier') {
  console.error('--role doit valoir admin ou caissier');
  process.exit(1);
}
const generated = !process.env.NEW_USER_PASSWORD;
const password = process.env.NEW_USER_PASSWORD ?? randomBytes(9).toString('base64url');
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, max: 1 });
try {
  const hash = await hashPassword(password);
  // « Admin » et « admin » : même compte.
  const { rows: [same] } = await pool.query('SELECT username FROM users WHERE lower(username) = lower($1)', [values.username]);
  if (same) values.username = same.username as string;
  const { rows } = await pool.query(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $2, $3, $4)
     ON CONFLICT (username) DO ${values.reset ? 'UPDATE SET password_hash = EXCLUDED.password_hash, token_version = users.token_version + 1, active = true' : 'NOTHING'}
     RETURNING id`,
    [values.username, values.name ?? values.username, hash, values.role],
  );
  if (!rows[0]) {
    console.error(`Le compte « ${values.username} » existe déjà (ajoutez --reset pour réinitialiser son mot de passe).`);
    process.exitCode = 1;
  } else {
    console.log(`✔ Compte « ${values.username} » (${values.role}) prêt.`);
    if (generated) console.log(`  Mot de passe généré : ${password}\n  Notez-le maintenant : il ne sera plus affiché.`);
  }
} finally {
  await pool.end();
}
