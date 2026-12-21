import { createHash } from 'node:crypto';
import { z } from 'zod';
import { formatAmount, refundDue, sameMeasure, type ReturnRequest, type Sale } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { withTransaction } from './db.js';
import { ApiError } from './errors.js';
import type { AuthUser } from './auth.js';
import { loadCashSession } from './cash.js';
import { lockCustomer, recordReturn } from './loyalty.js';
import { loadSale } from './sales.js';

export const returnSchema = z.object({
  idempotencyKey: z.uuid(),
  lines: z.array(z.object({ lineId: z.number().int().positive(), quantity: z.number().int().min(1).max(10_000) })).min(1, 'Choisissez au moins un article').max(200)
    .refine((l) => new Set(l.map((x) => x.lineId)).size === l.length, 'Article choisi deux fois'),
  method: z.enum(['especes', 'carte']),
  restock: z.boolean(),
  reason: z.string().trim().min(1, 'Motif obligatoire').max(120),
  expectedRefund: z.number().int().min(0).max(1_000_000_000),
});

/** Retour d'articles : remboursement, caisse, stock et Club, dans une même transaction. */
export async function createReturn(pool: Pool, user: AuthUser, saleId: number, req: ReturnRequest): Promise<Sale> {
  const hash = createHash('sha256').update(JSON.stringify([saleId, [...req.lines].sort((a, b) => a.lineId - b.lineId), req.method, req.restock])).digest('hex');
  return withTransaction(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [req.idempotencyKey]);
    const { rows: [done] } = await c.query('SELECT sale_id, request_hash FROM sale_returns WHERE idempotency_key = $1', [req.idempotencyKey]);
    if (done) {
      if (done.request_hash !== hash) throw new ApiError('IDEMPOTENCY_CONFLICT', 'Cette clé a déjà servi pour un autre retour.');
      return (await loadSale(c, 'id', done.sale_id))!;
    }

    // Même ordre de verrous que l'encaissement : caisse, client, produits, catégories.
    const { rows: [cash] } = await c.query('SELECT id FROM cash_sessions WHERE closed_at IS NULL FOR UPDATE');
    if (!cash) throw new ApiError('CASH_CLOSED', 'La caisse est fermée : ouvrez-la avant d’enregistrer un retour.');
    const { rows: [sale] } = await c.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [saleId]);
    if (!sale || (user.role !== 'admin' && sale.cashier_id !== user.id)) throw new ApiError('NOT_FOUND', 'Vente introuvable.');
    if (sale.customer_id) await lockCustomer(c, sale.customer_id, true);

    const { rows: lines } = await c.query('SELECT * FROM sale_lines WHERE sale_id = $1', [saleId]);
    const picked = req.lines.map((r) => {
      const line = lines.find((l) => l.id === r.lineId);
      if (!line) throw new ApiError('VALIDATION', 'Cet article ne figure pas sur le ticket.');
      const left = line.quantity - line.returned_quantity;
      if (r.quantity > left) {
        throw new ApiError('CONFLICT', left > 0 ? `${line.name} : ${left} article${left > 1 ? 's' : ''} au plus peuvent encore être retournés.` : `${line.name} a déjà été retourné.`);
      }
      return { line, quantity: r.quantity };
    });

    const before = sale.returned_millimes as number;
    const after = before + picked.reduce((n, p) => n + p.line.unit_price_millimes * p.quantity, 0);
    const amount = refundDue({ subtotal: sale.subtotal_millimes, total: sale.total_millimes }, before, after);
    if (amount !== req.expectedRefund) {
      throw new ApiError('TOTAL_MISMATCH', 'Ce ticket a changé entre-temps : vérifiez le montant à rembourser.', { expected: req.expectedRefund, actual: amount });
    }
    if (req.method === 'especes') {
      const { expectedCash } = (await loadCashSession(c, cash.id))!;
      if (amount > expectedCash) {
        throw new ApiError('INSUFFICIENT_CASH', `Il n’y a que ${formatAmount(expectedCash)} TND attendus dans le tiroir : ajoutez des espèces ou remboursez par carte.`);
      }
    }

    const { rows: [ret] } = await c.query(
      `WITH n AS (SELECT nextval(pg_get_serial_sequence('sale_returns', 'id')) AS id)
       INSERT INTO sale_returns (id, return_number, idempotency_key, request_hash, sale_id, cash_session_id, user_id, method, amount_millimes, restocked, reason)
       SELECT n.id, 'RT-' || lpad(n.id::text, 6, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9 FROM n RETURNING id`,
      [req.idempotencyKey, hash, saleId, cash.id, user.id, req.method, amount, req.restock, req.reason],
    );
    for (const { line, quantity } of picked) {
      await c.query('INSERT INTO sale_return_lines (return_id, sale_line_id, quantity) VALUES ($1, $2, $3)', [ret.id, line.id, quantity]);
      await c.query('UPDATE sale_lines SET returned_quantity = returned_quantity + $1 WHERE id = $2', [quantity, line.id]);
    }
    await c.query('UPDATE sales SET returned_millimes = $1, refunded_millimes = refunded_millimes + $2 WHERE id = $3', [after, amount, saleId]);

    if (req.restock) await restock(c, saleId, picked.map((p) => ({ productId: p.line.product_id, sold: p.line.quantity, quantity: p.quantity })), user);
    if (sale.customer_id) await recordReturn(c, { saleId, returnId: ret.id, customerId: sale.customer_id, amount, full: after === sale.subtotal_millimes, userId: user.id });
    return (await loadSale(c, 'id', saleId))!;
  });
}

/** Remet en stock ce que la vente avait retiré : l'article, et l'ingrédient des catégories s'il est prélevé à la vente. */
async function restock(c: PoolClient, saleId: number, items: { productId: number; sold: number; quantity: number }[], user: AuthUser) {
  const ids = items.map((i) => i.productId);
  const { rows: products } = await c.query('SELECT * FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
  const { rows: categories } = await c.query(
    `SELECT id, unit, stock FROM categories WHERE stock IS NOT NULL AND id IN (SELECT category_id FROM product_categories WHERE product_id = ANY($1::int[]))
     ORDER BY id FOR NO KEY UPDATE`, [ids],
  );
  const { rows: links } = await c.query('SELECT product_id, category_id, quantity FROM product_categories WHERE quantity > 0 AND product_id = ANY($1::int[])', [ids]);
  const { rows: sold } = await c.query(`SELECT product_id, category_id, delta, unit FROM stock_movements WHERE sale_id = $1 AND reason = 'vente'`, [saleId]);
  const back = new Map<number, number>();

  for (const p of products) {
    const item = items.find((i) => i.productId === p.id)!;
    const moved = sold.find((m) => m.product_id === p.id);
    const tracked = p.track_stock && moved;
    if (tracked) {
      // Quantité réellement retirée à la vente, sauf si le produit a changé d'unité depuis.
      const per = sameMeasure(moved.unit, p.unit) ? Math.round(-moved.delta / item.sold) : p.unit_quantity;
      const { rows: [u] } = await c.query('UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2 RETURNING stock', [per * item.quantity, p.id]);
      await c.query(
        `INSERT INTO stock_movements (product_id, delta, stock_after, reason, sale_id, user_id, unit) VALUES ($1, $2, $3, 'retour', $4, $5, $6)`,
        [p.id, per * item.quantity, u.stock, saleId, user.id, p.unit],
      );
    }
    for (const l of links.filter((x) => x.product_id === p.id)) {
      if (!categories.some((k) => k.id === l.category_id)) continue;
      const quantity = l.quantity * item.quantity;
      if (p.track_stock && p.draw_on_stock) {
        // L'article revient en stock avec son ingrédient, déjà prélevé : la prochaine vente ne le retirera pas une seconde fois.
        if (tracked) await c.query('UPDATE product_categories SET drawn = drawn + $1 WHERE product_id = $2 AND category_id = $3', [quantity, p.id, l.category_id]);
      } else if (sold.some((m) => m.category_id === l.category_id)) {
        back.set(l.category_id, (back.get(l.category_id) ?? 0) + quantity);
      }
    }
  }
  for (const k of categories) {
    const quantity = back.get(k.id);
    if (!quantity) continue;
    await c.query('UPDATE categories SET stock = $1 WHERE id = $2', [k.stock + quantity, k.id]);
    await c.query(
      `INSERT INTO stock_movements (category_id, delta, stock_after, reason, sale_id, user_id, unit) VALUES ($1, $2, $3, 'retour', $4, $5, $6)`,
      [k.id, quantity, k.stock + quantity, saleId, user.id, k.unit],
    );
  }
}
