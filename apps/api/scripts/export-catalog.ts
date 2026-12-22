// Copie le catalogue en ligne (lecture seule) pour l'installateur autonome : catégories, produits, prix, stocks,
// photos et informations du ticket. Ni comptes, ni ventes, ni caisses.
//   npm run catalog:export
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db.js';
import { requireEnv } from '../src/config.js';
import { sniffImage } from '../src/photos.js';
import { LOCAL_PHOTO_BASE } from '../src/local/photos.js';

const out = fileURLToPath(new URL('../../desktop/build/catalogue/', import.meta.url));
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), max: 1 });
try {
  const json = async (sql: string) => JSON.parse((await pool.query(`SELECT coalesce(json_agg(x), '[]')::text AS j FROM (${sql}) x`)).rows[0].j) as Record<string, any>[];
  const categories = await json('SELECT * FROM categories ORDER BY id');
  const products = await json('SELECT * FROM products ORDER BY id');
  const productCategories = await json('SELECT * FROM product_categories ORDER BY product_id, position');
  const shop = (await pool.query(`SELECT value FROM settings WHERE key = 'shop'`)).rows[0]?.value ?? null;

  const photos: { name: string; bytes: Buffer }[] = [];
  for (const row of [...categories, ...products]) {
    if (!row.image_url) continue;
    const res = await fetch(row.image_url);
    const bytes = Buffer.from(await res.arrayBuffer());
    const mime = res.ok && sniffImage(bytes);
    if (!mime) throw new Error(`Photo illisible pour « ${row.name} » (HTTP ${res.status})`);
    const name = `photo-${randomUUID()}.${{ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime]}`;
    photos.push({ name, bytes });
    row.image_url = LOCAL_PHOTO_BASE + name;
    row.image_key = name;
  }
  // Tout est téléchargé : on remplace l'ancienne copie seulement maintenant.
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'photos'), { recursive: true });
  for (const p of photos) writeFileSync(join(out, 'photos', p.name), p.bytes);
  writeFileSync(join(out, 'catalogue.json'), JSON.stringify({ categories, products, productCategories, shop }, null, 1));
  const active = products.filter((p) => p.active);
  console.log(`✔ Catalogue copié : ${categories.length} matières premières, ${products.length} produits, ${photos.length} photo(s).`);
  console.log(`  À compléter : ${active.filter((p) => p.price_millimes <= 0).length} sans prix, ${active.filter((p) => p.track_stock && p.stock <= 0).length} sans stock.`);
} finally {
  await pool.end();
}
