import { createPool, withTransaction } from '../src/db.js';
import { requireEnv } from '../src/config.js';
import { linkMainCategories } from '../src/links.js';
import { CATALOG, CATEGORIES, CATEGORY_COLOR } from '../src/catalog-seed.js';

/**
 * Insère le catalogue Jar'Monie (56 codes-barres Code 128 du PDF) sans jamais écraser un produit existant,
 * puis vérifie que chaque code-barres du document est présent en base avec le bon libellé.
 */
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, max: 1 });
try {
  const inserted = await withTransaction(pool, async (c) => {
    for (const [i, name] of CATEGORIES.entries()) {
      await c.query(
        'INSERT INTO categories (name, sort_order, color) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING',
        [name, (i + 1) * 10, CATEGORY_COLOR[name]],
      );
    }
    let n = 0;
    for (const [barcode, name, variant, cat] of CATALOG) {
      const r = await c.query(
        `INSERT INTO products (sku, barcode, name, variant, category_id, price_millimes, stock)
         SELECT $1, $2, $3, $4, id, 0, 0 FROM categories WHERE name = $5
         ON CONFLICT DO NOTHING`,
        [`JM-${barcode.slice(-3)}`, barcode, name, variant, cat],
      );
      n += r.rowCount ?? 0;
    }
    await linkMainCategories(c);
    return n;
  });
  console.log(`✔ Catalogue : ${inserted} produit(s) ajouté(s) (${CATALOG.length - inserted} déjà présent(s)).`);

  // Contrôle : chaque code-barres du PDF doit exister et désigner le bon produit.
  const { rows } = await pool.query('SELECT barcode, name, variant FROM products WHERE barcode = ANY($1::text[])', [CATALOG.map((r) => r[0])]);
  const byCode = new Map(rows.map((r) => [r.barcode as string, r]));
  const missing = CATALOG.filter(([code]) => !byCode.has(code)).map(([code]) => code);
  const renamed = CATALOG.filter(([code, name, variant]) => {
    const r = byCode.get(code);
    return r && (r.name !== name || (r.variant ?? null) !== variant);
  }).map(([code, name]) => `${code} (${name} → ${byCode.get(code)!.name})`);
  console.log(`✔ Codes-barres : ${CATALOG.length - missing.length}/${CATALOG.length} présents en base.`);
  if (missing.length) console.log(`  ✘ Absents (référence JM-xxx déjà prise ?) : ${missing.join(', ')}`);
  if (renamed.length) console.log(`  ℹ Libellé modifié depuis l'import (conservé) : ${renamed.join(' ; ')}`);
  if (missing.length) process.exitCode = 1;
} finally {
  await pool.end();
}
