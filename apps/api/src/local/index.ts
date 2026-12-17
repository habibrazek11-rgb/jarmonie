import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite, PGliteOptions } from '@electric-sql/pglite';
import { z } from 'zod';
import { buildApp } from '../app.js';
import { hashPassword } from '../auth.js';
import { withTransaction, type Pool } from '../db.js';
import { linkMainCategories } from '../links.js';
import { migrate } from '../migrate.js';
import { cleanupPhotos } from '../photos.js';
import { createBackup, insertRows, readBackup, restoreBackup } from './backup.js';
import { openLocalPool, syncFile } from './database.js';
import { LOCAL_PHOTO_NAME, localPhotoStorage, writePhoto } from './photos.js';

export { LOCAL_PHOTO_NAME };

export interface LocalOptions {
  /** Dossier des données du poste (conservé lors des mises à jour et de la désinstallation). */
  dir: string;
  migrationsDir: string;
  /** Catalogue livré avec l'installateur, chargé uniquement au tout premier démarrage. */
  catalogDir?: string;
  createDb: (o: PGliteOptions) => Promise<PGlite>;
}

const ownerSchema = z.object({
  displayName: z.string().trim().min(1, 'Nom obligatoire.').max(80),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Identifiant : 3 à 32 caractères (lettres sans accent, chiffres, . _ -).'),
  password: z.string().min(6, 'Mot de passe : 6 caractères minimum.').max(128),
});

const AUTO_NAME = /^auto-[\dT-]+\.jmsauv$/;
const KEEP_AUTO = 30;

export const autoBackupDir = (dir: string) => join(dir, 'sauvegardes');
/** Sauvegardes automatiques, de la plus récente à la plus ancienne. */
export function listAutoBackups(dir: string): { path: string; at: Date }[] {
  const d = autoBackupDir(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => AUTO_NAME.test(f)).sort().reverse().map((f) => ({ path: join(d, f), at: statSync(join(d, f)).mtime }));
}

/** Écrit un fichier sans jamais laisser une version partielle sous son nom définitif. */
export function writeSafely(path: string, bytes: Buffer) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, bytes);
  syncFile(tmp);
  renameSync(tmp, path);
}

/** Met de côté une base (jamais supprimée) : elle ne s'ouvre plus, ou le poste repart de zéro. */
export function setAsideDatabase(dir: string, label = 'illisible') {
  renameSync(join(dir, 'base'), join(dir, `base-${label}-${stamp()}`));
}
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

export type LocalServer = Awaited<ReturnType<typeof startLocal>>;

/** Démarre la caisse autonome : base embarquée, API sur la boucle locale uniquement, photos sur le disque. */
export async function startLocal(o: LocalOptions) {
  mkdirSync(o.dir, { recursive: true });
  const photosDir = join(o.dir, 'photos');
  const secretFile = join(o.dir, 'secret');
  if (!existsSync(secretFile)) writeSafely(secretFile, Buffer.from(randomBytes(48).toString('base64url')));

  const pool = await openLocalPool(join(o.dir, 'base'), o.createDb);
  try {
    await migrate(pool, o.migrationsDir, () => undefined);
    await loadCatalog(pool, photosDir, o.catalogDir);
  } catch (e) {
    await pool.end().catch(() => undefined);
    throw e;
  }
  const storage = localPhotoStorage(photosDir);
  const app = await buildApp({ pool, jwtSecret: readFileSync(secretFile, 'utf8'), photoStorage: storage });
  // Port libre choisi par Windows, accessible depuis ce poste uniquement.
  const url = await app.listen({ host: '127.0.0.1', port: 0 });

  const clean = () => cleanupPhotos(pool, storage, { orphans: true }).catch((e) => console.warn('[photos]', (e as Error).message));
  void clean();
  const timer = setInterval(() => void clean(), 6 * 3600_000);
  timer.unref();

  const needsOwner = async () => !(await pool.query('SELECT 1 FROM users LIMIT 1')).rows.length;

  const autoBackup = async () => {
    if (await needsOwner()) return;
    mkdirSync(autoBackupDir(o.dir), { recursive: true });
    writeSafely(join(autoBackupDir(o.dir), `auto-${stamp()}.jmsauv`), await createBackup(pool, photosDir, false));
    for (const old of listAutoBackups(o.dir).slice(KEEP_AUTO)) rmSync(old.path, { force: true });
  };

  return {
    url, photosDir, needsOwner, autoBackup,
    /** Compte créé mais aucune vente : le poste peut encore repartir de zéro (installation d'essai, mot de passe oublié). */
    async canStartOver() {
      const { rows: [r] } = await pool.query('SELECT EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM sales) AS ok');
      return r.ok as boolean;
    },
    /** Premier démarrage : compte administrateur choisi par le propriétaire. Refusé dès qu'un compte existe. */
    async createOwner(input: unknown) {
      const r = ownerSchema.safeParse(input);
      if (!r.success) throw new Error(r.error.issues[0]!.message);
      const hash = await hashPassword(r.data.password);
      await withTransaction(pool, async (c) => {
        if ((await c.query('SELECT 1 FROM users LIMIT 1')).rows.length) throw new Error('Un compte existe déjà : connectez-vous.');
        await c.query(`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,'admin')`, [r.data.username, r.data.displayName, hash]);
      });
    },
    async backupTo(path: string) {
      const bytes = await createBackup(pool, photosDir, true);
      writeSafely(path, bytes);
      // Relecture depuis le support : une clé USB défectueuse doit être signalée maintenant, pas le jour de la panne.
      readBackup(readFileSync(path));
    },
    async restoreFrom(path: string) {
      const b = readBackup(readFileSync(path));
      await autoBackup();
      await restoreBackup(pool, photosDir, b);
    },
    async stop() {
      clearInterval(timer);
      await app.close();
      await autoBackup().catch((e) => console.warn('[sauvegarde]', (e as Error).message));
      await pool.end();
    },
  };
}

/** Charge le catalogue livré (catégories, produits, prix, stocks, photos, boutique) dans une base vide. */
async function loadCatalog(pool: Pool, photosDir: string, dir?: string) {
  const file = dir && join(dir, 'catalogue.json');
  if (!file || !existsSync(file)) return;
  const empty = async () => !(await pool.query('SELECT 1 FROM products UNION ALL SELECT 1 FROM categories UNION ALL SELECT 1 FROM users LIMIT 1')).rows.length;
  if (!(await empty())) return;
  const c = JSON.parse(readFileSync(file, 'utf8')) as { categories: Record<string, unknown>[]; products: Record<string, unknown>[]; productCategories?: Record<string, unknown>[]; shop: unknown };
  const photos = join(dir, 'photos');
  if (existsSync(photos)) for (const f of readdirSync(photos)) if (LOCAL_PHOTO_NAME.test(f)) writePhoto(photosDir, f, readFileSync(join(photos, f)));
  await withTransaction(pool, async (db) => {
    await insertRows(db, 'categories', c.categories);
    await insertRows(db, 'products', c.products);
    await insertRows(db, 'product_categories', c.productCategories ?? []);
    await linkMainCategories(db);
    if (c.shop) await db.query(`UPDATE settings SET value = $1 WHERE key = 'shop'`, [JSON.stringify(c.shop)]);
    await db.query(`INSERT INTO stock_movements (product_id, delta, stock_after, reason, note, unit)
      SELECT id, stock, stock, 'inventaire', 'Stock initial', unit FROM products WHERE stock > 0`);
    await db.query(`INSERT INTO stock_movements (category_id, delta, stock_after, reason, note, unit)
      SELECT id, stock, stock, 'inventaire', 'Stock initial', unit FROM categories WHERE stock > 0`);
  });
}
