import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { withTransaction, type Pool } from '../db.js';
import { linkMainCategories } from '../links.js';
import { LOCAL_PHOTO_BASE, LOCAL_PHOTO_NAME, writePhoto } from './photos.js';

/** Fichier : signature, taille des données compressées, données (JSON gzip), puis les photos à la suite. */
const MAGIC = Buffer.from('JMSAUV01');
/** Ordre d'insertion : une table vient toujours après celles qu'elle référence. Les sessions de connexion sont exclues. */
const TABLES = [
  'users', 'categories', 'products', 'product_categories', 'cash_sessions', 'customers', 'customer_consents', 'sales', 'sale_lines', 'sale_returns', 'sale_return_lines',
  'club_points', 'club_tiers', 'club_rewards', 'campaigns', 'club_messages', 'stock_movements', 'cash_movements',
  'settings', 'photo_uploads', 'photo_deletions', 'employees', 'time_entries', 'leaves',
  'pay_operations', 'attendance_days', 'hr_corrections', 'salary_payments',
] as const;
/** Tables ajoutées par une migration : normalement absentes des sauvegardes faites avant elle. */
const HR_MIGRATION = '005_unites_autorisations_personnel.sql';
const LINKS_MIGRATION = '006_stock_categories.sql';
const CLUB_MIGRATION = '010_club_retours.sql';
const PAY_MIGRATION = '012_paie_primes_avances.sql';
const SALARY_MIGRATION = '013_salaires_payes.sql';
const CLUB_TABLES = ['customers', 'customer_consents', 'sale_returns', 'sale_return_lines', 'club_points', 'club_tiers', 'club_rewards', 'campaigns', 'club_messages'] as const;
const ADDED_BY: Partial<Record<(typeof TABLES)[number], string>> = {
  ...Object.fromEntries(CLUB_TABLES.map((t) => [t, CLUB_MIGRATION])),
  employees: HR_MIGRATION, time_entries: HR_MIGRATION, leaves: HR_MIGRATION,
  pay_operations: PAY_MIGRATION, attendance_days: PAY_MIGRATION, hr_corrections: PAY_MIGRATION, salary_payments: SALARY_MIGRATION, product_categories: LINKS_MIGRATION,
};

interface BackupData {
  createdAt: string;
  migrations: string[];
  tables: Record<string, Record<string, unknown>[]>;
  photos: { name: string; size: number }[];
}
export interface Backup extends Omit<BackupData, 'photos'> { photos: Map<string, Buffer> }

/** Copie complète et cohérente (une seule transaction) des données, avec les photos si demandé. */
export async function createBackup(pool: Pool, photosDir: string, withPhotos: boolean): Promise<Buffer> {
  const data = await withTransaction(pool, async (c) => {
    const tables: BackupData['tables'] = {};
    for (const t of TABLES) {
      const { rows: [r] } = await c.query(`SELECT coalesce(json_agg(x), '[]')::text AS j FROM (SELECT * FROM ${t}) x`);
      tables[t] = JSON.parse(r.j);
    }
    const { rows } = await c.query('SELECT version FROM schema_migrations ORDER BY version');
    return { tables, migrations: rows.map((r) => r.version as string) };
  });
  const names = withPhotos && existsSync(photosDir) ? readdirSync(photosDir).filter((f) => LOCAL_PHOTO_NAME.test(f)) : [];
  const files = names.map((name) => ({ name, bytes: readFileSync(join(photosDir, name)) }));
  const meta: BackupData = { createdAt: new Date().toISOString(), ...data, photos: files.map((f) => ({ name: f.name, size: f.bytes.length })) };
  const body = gzipSync(JSON.stringify(meta));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([MAGIC, size, body, ...files.map((f) => f.bytes)]);
}

/** Lit et contrôle une sauvegarde sans rien modifier. */
export function readBackup(bytes: Buffer): Backup {
  if (bytes.length < 12 || !bytes.subarray(0, 8).equals(MAGIC)) throw new Error('Ce fichier n’est pas une sauvegarde Jar’Monie.');
  let pos = 12 + bytes.readUInt32LE(8);
  let d: BackupData;
  try {
    d = JSON.parse(gunzipSync(bytes.subarray(12, pos)).toString('utf8'));
  } catch {
    throw new Error('Cette sauvegarde est abîmée ou incomplète.');
  }
  for (const t of TABLES) if (d.tables && !d.tables[t] && ADDED_BY[t] && !d.migrations.includes(ADDED_BY[t])) d.tables[t] = [];
  if (!TABLES.every((t) => Array.isArray(d.tables?.[t]))) throw new Error('Cette sauvegarde est incomplète.');
  if (!d.tables.users!.some((u) => u.role === 'admin' && u.active)) throw new Error('Cette sauvegarde ne contient aucun administrateur actif.');
  const photos = new Map<string, Buffer>();
  for (const p of d.photos) {
    photos.set(p.name, bytes.subarray(pos, pos + p.size));
    pos += p.size;
  }
  if (pos !== bytes.length) throw new Error('Cette sauvegarde est abîmée ou incomplète.');
  return { ...d, photos };
}

/** Remplace toutes les données par celles de la sauvegarde. En cas d'erreur, les données actuelles restent en place. */
export async function restoreBackup(pool: Pool, photosDir: string, b: Backup): Promise<void> {
  const { rows } = await pool.query('SELECT version FROM schema_migrations');
  const known = new Set(rows.map((r) => r.version as string));
  if (b.migrations.some((m) => !known.has(m))) throw new Error('Sauvegarde créée par une version plus récente : mettez d’abord l’application à jour.');
  for (const [name, bytes] of b.photos) writePhoto(photosDir, name, bytes);
  const present = existsSync(photosDir) ? readdirSync(photosDir) : [];
  await withTransaction(pool, async (c) => {
    await c.query(`TRUNCATE auth_sessions, ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
    for (const t of TABLES) await insertRows(c, t, b.tables[t]!);
    // Sauvegarde d'avant le Club : palier proposé par défaut, comme sur une base neuve.
    if (!b.migrations.includes(CLUB_MIGRATION)) await c.query(`INSERT INTO club_tiers (name, threshold_millimes, days) VALUES ('Palier 300 DT', 300000, 90)`);
    if (!b.migrations.includes(LINKS_MIGRATION)) await linkMainCategories(c);
    // Photo absente du poste (sauvegarde automatique, sans photos) : la fiche retrouve le bocal par défaut.
    for (const t of ['products', 'categories']) {
      await c.query(`UPDATE ${t} SET image_url = NULL, image_key = NULL WHERE image_url LIKE $1 AND NOT (image_key = ANY($2::text[]))`, [LOCAL_PHOTO_BASE + '%', present]);
    }
  });
}

interface Db { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }

/** Insère des lignes JSON en conservant leurs identifiants, puis recale le compteur de la table. */
export async function insertRows(c: Db, table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  // Colonnes présentes dans le fichier : une colonne ajoutée depuis garde sa valeur par défaut.
  const columns = Object.keys(rows[0]!);
  if (columns.some((k) => !/^[a-z_]+$/.test(k))) throw new Error('Sauvegarde invalide.');
  const list = columns.join(', ');
  for (let i = 0; i < rows.length; i += 1000) {
    await c.query(`INSERT INTO ${table} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${table}, $1::json)`, [JSON.stringify(rows.slice(i, i + 1000))]);
  }
  if (typeof rows[0]!.id === 'number') {
    await c.query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT max(id) FROM ${table}))`);
  }
}
