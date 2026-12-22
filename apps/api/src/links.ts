import { can, defaultConsumption, drawTarget, formatQty, sameMeasure, suggestedThreshold } from '@jarmonie/shared';
import type { PoolClient } from './db.js';
import type { AuthUser } from './auth.js';
import { ApiError } from './errors.js';

export interface LinkInput {
  categoryId: number;
  quantity: number;
  /** Définis depuis la fiche produit quand la catégorie n'en a pas encore. */
  unit?: string | null;
  stock?: number;
}

/**
 * Complète, depuis la fiche produit, une catégorie sans unité ou sans stock. Une valeur déjà définie n'est jamais remplacée :
 * la quantité saisie serait comprise dans une autre unité.
 */
async function completeCategories(c: PoolClient, links: LinkInput[], user: AuthUser) {
  const wanted = links.filter((l) => l.unit || l.stock !== undefined).sort((a, b) => a.categoryId - b.categoryId);
  for (const l of wanted) {
    const { rows: [k] } = await c.query('SELECT name, unit, stock FROM categories WHERE id = $1 FOR NO KEY UPDATE', [l.categoryId]);
    if (!k) continue; // signalé par setLinks
    let unit: string | null = k.unit;
    if (l.unit && !sameMeasure(unit, l.unit)) {
      if (unit !== null || k.stock !== null) throw new ApiError('CONFLICT', `L’unité de « ${k.name} » a changé entre-temps : rechargez l’écran.`);
      unit = l.unit;
      await c.query('UPDATE categories SET unit = $1 WHERE id = $2', [unit, l.categoryId]);
      await c.query('UPDATE product_categories SET quantity = 0, drawn = 0 WHERE category_id = $1', [l.categoryId]); // comptées à la pièce jusque-là
    }
    if (l.stock === undefined) continue;
    if (!can(user, 'stock.write')) throw new ApiError('FORBIDDEN', 'Vous n’avez pas l’autorisation de modifier les stocks.');
    if (k.stock !== null) throw new ApiError('CONFLICT', `« ${k.name} » a déjà un stock : rechargez l’écran.`);
    await c.query('UPDATE categories SET stock = $1, low_stock_threshold = CASE WHEN low_stock_threshold = 0 THEN $3 ELSE low_stock_threshold END WHERE id = $2',
      [l.stock, l.categoryId, suggestedThreshold(l.stock)]);
    if (l.stock > 0) {
      await c.query(
        `INSERT INTO stock_movements (category_id, delta, stock_after, reason, user_id, note, unit) VALUES ($1, $2, $2, 'inventaire', $3, 'Stock initial', $4)`,
        [l.categoryId, l.stock, user.id, unit],
      );
    }
  }
}

interface LockedCategory { id: number; name: string; unit: string | null; stock: number | null }
interface Held { items: number; draw: boolean }

/** Verrouille des catégories dans un ordre stable (le même que l'encaissement). */
async function lockCategories(c: PoolClient, ids: number[]): Promise<Map<number, LockedCategory>> {
  const { rows } = await c.query('SELECT id, name, unit, stock FROM categories WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE', [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Prélève (take > 0) ou rend (take < 0) une quantité au stock d'une catégorie suivie, avec un mouvement tracé. */
async function drawFrom(c: PoolClient, k: LockedCategory, take: number, items: number, user: AuthUser, note: string) {
  if (!take || k.stock === null) return;
  const stock = k.stock - take;
  if (stock < 0) {
    throw new ApiError('INSUFFICIENT_STOCK', `Stock de « ${k.name} » insuffisant : il reste ${formatQty(k.stock, k.unit)}, il faut ${formatQty(take, k.unit)} pour ${items} article${items > 1 ? 's' : ''}.`);
  }
  await c.query('UPDATE categories SET stock = $1 WHERE id = $2', [stock, k.id]);
  await c.query(
    `INSERT INTO stock_movements (category_id, delta, stock_after, reason, user_id, note, unit) VALUES ($1, $2, $3, 'fabrication', $4, $5, $6)`,
    [k.id, -take, stock, user.id, note.slice(0, 200), k.unit],
  );
  k.stock = stock;
}

const itemsText = (n: number) => `${n} article${n > 1 ? 's' : ''}`;

/**
 * Enregistre les catégories d'un produit, dans l'ordre donné (la première est la principale ; links null : inchangées), puis ajuste
 * leur stock selon les articles en stock. La ligne du produit doit être verrouillée. before : état avant modification, null à la création.
 */
export async function setLinks(c: PoolClient, product: { id: number; label: string }, links: LinkInput[] | null, before: Held | null, after: Held, user: AuthUser) {
  const { rows: old } = await c.query('SELECT category_id, quantity, drawn FROM product_categories WHERE product_id = $1 ORDER BY position, category_id', [product.id]);
  const next: LinkInput[] = links ?? old.map((o) => ({ categoryId: o.category_id, quantity: o.quantity }));
  const ids = next.map((l) => l.categoryId);
  let categories = await lockCategories(c, [...ids, ...old.map((o) => o.category_id as number)]);
  if (ids.some((id) => !categories.has(id))) throw new ApiError('VALIDATION', 'Une des matières premières choisies n’existe plus : rechargez l’écran.');
  if (next.some((l) => l.unit || l.stock !== undefined)) {
    await completeCategories(c, next, user);
    categories = await lockCategories(c, [...categories.keys()]);
  }

  // Retours d'abord : une catégorie retirée ou moins consommée libère son stock.
  for (const o of old) {
    if (o.drawn > 0 && !ids.includes(o.category_id)) await drawFrom(c, categories.get(o.category_id)!, -o.drawn, after.items, user, `${product.label} : matière première retirée du produit`);
  }
  const drawn: number[] = [];
  for (const l of next) {
    const k = categories.get(l.categoryId)!;
    const o = old.find((x) => x.category_id === l.categoryId);
    const held = (o?.drawn ?? 0) as number;
    let target = drawTarget(before && o ? { ...before, quantity: o.quantity, drawn: o.drawn } : null, { ...after, quantity: l.quantity });
    // Catégorie non suivie : rien à prélever maintenant ; ce qui l'a été reste acquis.
    if (k.stock === null) target = Math.min(target, held);
    else await drawFrom(c, k, target - held, after.items, user, `${product.label} : ${target ? `${itemsText(after.items)} en stock` : 'retiré à chaque vente'}`);
    drawn.push(target);
  }
  await c.query('DELETE FROM product_categories WHERE product_id = $1', [product.id]);
  if (!ids.length) return;
  await c.query(
    `INSERT INTO product_categories (product_id, category_id, quantity, position, drawn)
     SELECT $1, l.id, l.q, l.ord, l.d FROM unnest($2::int[], $3::int[], $4::int[]) WITH ORDINALITY AS l(id, q, d, ord)`,
    [product.id, ids, next.map((l) => l.quantity), drawn],
  );
}

/**
 * Articles ajoutés au stock d'un produit (réapprovisionnement…) ou retirés (inventaire, perte). La ligne du produit doit être verrouillée.
 * update false : le stock des catégories ne bouge pas (perte : les ingrédients sont perdus ; ajout : ils seront retirés à la vente).
 */
export async function drawForItems(c: PoolClient, product: { id: number; label: string; draw: boolean }, delta: number, update: boolean, user: AuthUser) {
  if (!delta || (delta > 0 && (!product.draw || !update))) return;
  const { rows: links } = await c.query('SELECT category_id, quantity, drawn FROM product_categories WHERE product_id = $1 AND quantity > 0 ORDER BY category_id', [product.id]);
  const categories = await lockCategories(c, links.map((l) => l.category_id));
  for (const l of links) {
    const k = categories.get(l.category_id)!;
    const items = delta > 0 ? (k.stock === null ? 0 : delta) : -Math.min(-delta, Math.floor(l.drawn / l.quantity));
    if (!items) continue;
    if (update) await drawFrom(c, k, items * l.quantity, Math.abs(items), user, `${product.label} : ${items > 0 ? '+' : '−'}${itemsText(Math.abs(items))}`);
    await c.query('UPDATE product_categories SET drawn = drawn + $1 WHERE product_id = $2 AND category_id = $3', [items * l.quantity, product.id, l.category_id]);
  }
}

/** Données venant d'avant la migration 006 (sauvegarde, catalogue livré) : rattache chaque produit à sa catégorie principale. */
export const linkMainCategories = (c: { query(text: string): Promise<unknown> }) => c.query(
  `INSERT INTO product_categories (product_id, category_id) SELECT id, category_id FROM products WHERE category_id IS NOT NULL ON CONFLICT DO NOTHING`,
);

/** Quantité consommée proposée aux produits de la catégorie qui n'en ont pas encore, d'après leur contenance (« 250 g »). */
export async function fillQuantities(c: PoolClient, categoryId: number, unit: string | null) {
  const { rows } = await c.query(
    `SELECT p.id, p.name, p.variant FROM product_categories pc JOIN products p ON p.id = pc.product_id
     WHERE pc.category_id = $1 AND pc.quantity = 0`, [categoryId],
  );
  for (const p of rows) {
    const q = defaultConsumption(unit, p.variant ?? '', p.name);
    if (q) await c.query('UPDATE product_categories SET quantity = $1 WHERE product_id = $2 AND category_id = $3', [q, p.id, categoryId]);
  }
}
