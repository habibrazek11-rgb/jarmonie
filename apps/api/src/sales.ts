import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  can, computeTotals, formatAmount, formatQty, itemsFromCategory,
  type CheckoutRequest, type CheckoutResponse, type Discount, type InsufficientStockDetail, type Sale,
} from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { isUniqueViolation } from './db.js';
import { ApiError } from './errors.js';
import type { AuthUser } from './auth.js';
import { rowToSale } from './mappers.js';
import { getSettings } from './settings.js';
import { checkClubDiscount, isClubDiscount, lockCustomer, recordSale, saleClub } from './loyalty.js';

const millimes = z.number().int().min(0).max(1_000_000_000);

export const checkoutSchema = z.object({
  idempotencyKey: z.uuid(),
  lines: z
    .array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(10_000) }))
    .min(1, 'Le panier est vide')
    .max(200),
  discount: z.discriminatedUnion('type', [
    z.object({ type: z.literal('none') }),
    z.object({ type: z.literal('percent'), value: z.number().int().min(0).max(100) }),
    z.object({ type: z.literal('amount'), value: millimes }),
    z.object({ type: z.literal('coupon'), value: z.number().int().min(0).max(100) }),
    z.object({ type: z.literal('points'), value: millimes.min(1) }),
    z.object({ type: z.literal('reward'), rewardId: z.number().int().positive(), mode: z.enum(['montant', 'pourcentage']), value: millimes.min(1) }),
  ]),
  payment: z.discriminatedUnion('method', [
    z.object({ method: z.literal('especes'), cashReceived: millimes }),
    z.object({ method: z.literal('carte'), cardReference: z.string().trim().max(64).nullish() }),
  ]),
  customerId: z.number().int().positive().nullish(),
  expectedTotal: millimes,
});

/** Empreinte du contenu de la demande : une même clé ne peut pas servir pour un autre panier. */
function requestHash(req: CheckoutRequest, lines: Map<number, number>): string {
  const canonical = JSON.stringify({
    lines: [...lines.entries()].sort((a, b) => a[0] - b[0]),
    discount: req.discount,
    payment: req.payment.method === 'especes'
      ? { method: 'especes', cashReceived: req.payment.cashReceived }
      : { method: 'carte', cardReference: req.payment.cardReference ?? null },
    ...(req.customerId ? { customerId: req.customerId } : {}),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function discountLabel(d: Discount): string | null {
  if (d.type === 'percent' && d.value > 0) return `Remise ${d.value} %`;
  if (d.type === 'coupon' && d.value > 0) return `Ticket de réduction ${d.value} %`;
  if (d.type === 'amount' && d.value > 0) return `Remise ${formatAmount(d.value)} TND`;
  return null;
}

export async function loadSale(db: Pool | PoolClient, where: 'id' | 'idempotency_key', value: unknown): Promise<Sale | null> {
  const { rows } = await db.query(
    `SELECT s.*, u.display_name AS cashier_name FROM sales s JOIN users u ON u.id = s.cashier_id WHERE s.${where} = $1`,
    [value],
  );
  const sale = rows[0];
  if (!sale) return null;
  const lines = await db.query('SELECT * FROM sale_lines WHERE sale_id = $1 ORDER BY id', [sale.id]);
  const returns = sale.returned_millimes > 0 ? (await db.query(
    `SELECT r.*, u.display_name AS user_name,
            (SELECT json_agg(json_build_object('name', l.name, 'variant', l.variant, 'quantity', x.quantity) ORDER BY x.id)
             FROM sale_return_lines x JOIN sale_lines l ON l.id = x.sale_line_id WHERE x.return_id = r.id) AS lines
     FROM sale_returns r JOIN users u ON u.id = r.user_id WHERE r.sale_id = $1 ORDER BY r.id`, [sale.id],
  )).rows : [];
  return rowToSale(sale, lines.rows, returns, sale.customer_id ? await saleClub(db, sale.id, sale.customer_id) : null);
}

export async function checkout(pool: Pool, user: AuthUser, req: CheckoutRequest): Promise<CheckoutResponse> {
  // Fusionne les lignes d'un même produit.
  const qty = new Map<number, number>();
  for (const l of req.lines) qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.quantity);
  const hash = requestHash(req, qty);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Sérialise les tentatives concurrentes portant la même clé d'idempotence.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [req.idempotencyKey]);

    const existing = await client.query('SELECT id, request_hash FROM sales WHERE idempotency_key = $1', [req.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_hash !== hash) {
        throw new ApiError('IDEMPOTENCY_CONFLICT', 'Cette clé d’encaissement a déjà servi pour une autre vente.');
      }
      const sale = await loadSale(client, 'id', existing.rows[0].id);
      await client.query('COMMIT');
      return { sale: sale!, replayed: true };
    }

    // La vente est rattachée à la session de caisse ouverte. FOR SHARE : une clôture (FOR UPDATE)
    // attend la fin des encaissements en cours, et inversement aucune vente ne s'ajoute à une caisse clôturée.
    const { rows: [cash] } = await client.query('SELECT id FROM cash_sessions WHERE closed_at IS NULL FOR SHARE');
    if (!cash) {
      throw new ApiError('CASH_CLOSED', 'La caisse est fermée : ouvrez une session de caisse (fond de caisse) avant d’encaisser.');
    }

    // Client du Club : verrouillé avant les produits, dans le même ordre que les retours.
    const customerId = req.customerId ?? null;
    if (customerId) await lockCustomer(client, customerId);

    // Verrouille les produits dans un ordre stable (évite les interblocages entre caisses).
    const ids = [...qty.keys()].sort((a, b) => a - b);
    const { rows: products } = await client.query(
      'SELECT * FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
      [ids],
    );
    const byId = new Map(products.map((p) => [p.id as number, p]));

    const unavailable = ids.filter((id) => {
      const p = byId.get(id);
      return !p || !p.active || p.price_millimes <= 0;
    });
    if (unavailable.length) {
      throw new ApiError('PRODUCT_UNAVAILABLE', 'Un ou plusieurs produits ne sont plus disponibles à la vente.', { productIds: unavailable });
    }

    // Catégories suivies, verrouillées après les produits et dans un ordre stable ; quantités relues une fois le verrou obtenu.
    const { rows: categories } = await client.query(
      `SELECT id, name, unit, stock FROM categories
       WHERE stock IS NOT NULL AND id IN (SELECT category_id FROM product_categories WHERE product_id = ANY($1::int[]))
       ORDER BY id FOR NO KEY UPDATE`, [ids],
    );
    const { rows: links } = await client.query(
      'SELECT product_id, category_id, quantity, drawn FROM product_categories WHERE quantity > 0 AND product_id = ANY($1::int[])', [ids],
    );
    // Ce qui a été prélevé à l'entrée en stock des articles n'est pas retiré une seconde fois.
    for (const l of links) l.used = Math.min(l.drawn, l.quantity * qty.get(l.product_id)!);
    const consumed = categories.map((k) => {
      const from = links.filter((l) => l.category_id === k.id);
      return { id: k.id as number, name: k.name as string, unit: k.unit as string | null, stock: k.stock as number, from,
        need: from.reduce((n, l) => n + l.quantity * qty.get(l.product_id)! - l.used, 0) };
    }).filter((k) => k.need > 0);

    const shortages: InsufficientStockDetail[] = [];
    for (const id of ids) {
      const p = byId.get(id)!;
      const requested = qty.get(id)!;
      // Le stock est compté dans l'unité du produit : un article vendu en consomme unit_quantity.
      if (p.track_stock && p.stock < requested * p.unit_quantity) {
        shortages.push({ productId: id, name: [p.name, p.variant].filter(Boolean).join(' '), requested, available: Math.floor(p.stock / p.unit_quantity) });
      }
    }
    const missing = consumed.filter((k) => k.stock < k.need);
    for (const k of missing) {
      for (const l of k.from) {
        const p = byId.get(l.product_id)!;
        shortages.push({
          productId: p.id, name: [p.name, p.variant].filter(Boolean).join(' '), requested: qty.get(p.id)!,
          available: itemsFromCategory(k.stock, l.quantity, 0, l.drawn), category: k.name,
        });
      }
    }
    if (shortages.length) {
      throw new ApiError('INSUFFICIENT_STOCK', missing[0]
        ? `Stock de « ${missing[0].name} » insuffisant : il reste ${formatQty(missing[0].stock, missing[0].unit)}, il faut ${formatQty(missing[0].need, missing[0].unit)}.`
        : 'Stock insuffisant pour finaliser la vente.', shortages);
    }

    const totals = computeTotals(ids.map((id) => ({ unitPrice: byId.get(id)!.price_millimes, quantity: qty.get(id)! })), req.discount);

    let label = discountLabel(req.discount);
    if (isClubDiscount(req.discount)) {
      // Points ou récompense validée par le responsable : ni autorisation de remise, ni plafond caissier.
      label = await checkClubDiscount(client, customerId, req.discount, totals);
    } else if (totals.discount > 0) {
      if (!can(user, 'sale.discount')) throw new ApiError('DISCOUNT_NOT_ALLOWED', 'Remise non autorisée.');
      if (req.discount.type === 'coupon') {
        // Taux décidé par l'administrateur : indépendant du plafond caissier, mais jamais choisi par le poste.
        const { couponPercent } = await getSettings(client);
        if (req.discount.value !== couponPercent) {
          throw new ApiError('DISCOUNT_NOT_ALLOWED', couponPercent > 0
            ? `Le ticket de réduction donne maintenant ${couponPercent} % : vérifiez le total avant d’encaisser.`
            : 'Les tickets de réduction ne sont plus acceptés.');
        }
      } else if (!can(user, 'sale.discount.unlimited')) {
        const { cashierMaxDiscountPercent } = await getSettings(client);
        if (totals.discountBasisPoints > cashierMaxDiscountPercent * 100) {
          throw new ApiError('DISCOUNT_NOT_ALLOWED', `Remise limitée à ${cashierMaxDiscountPercent} % pour un caissier. Demandez à un administrateur.`, {
            maxPercent: cashierMaxDiscountPercent,
          });
        }
      }
    }

    if (totals.total !== req.expectedTotal) {
      throw new ApiError('TOTAL_MISMATCH', 'Les prix ont changé depuis l’ajout au panier. Vérifiez le total avant d’encaisser.', {
        expected: req.expectedTotal, actual: totals.total,
      });
    }

    let cashReceived: number | null = null;
    let change: number | null = null;
    let cardReference: string | null = null;
    if (req.payment.method === 'especes') {
      if (req.payment.cashReceived < totals.total) throw new ApiError('INSUFFICIENT_CASH', 'Le montant reçu est inférieur au total.');
      cashReceived = req.payment.cashReceived;
      change = cashReceived - totals.total;
    } else {
      cardReference = req.payment.cardReference?.trim() || null;
    }

    const { rows: [sale] } = await client.query(
      `WITH n AS (SELECT nextval(pg_get_serial_sequence('sales', 'id')) AS id)
       INSERT INTO sales (id, ticket_number, idempotency_key, request_hash, cashier_id, subtotal_millimes,
                          discount_millimes, discount_label, total_millimes, payment_method,
                          cash_received_millimes, change_millimes, card_reference, cash_session_id, customer_id)
       SELECT n.id, 'JM-' || lpad(n.id::text, 6, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13 FROM n
       RETURNING id`,
      [req.idempotencyKey, hash, user.id, totals.subtotal, totals.discount, label, totals.total,
        req.payment.method, cashReceived, change, cardReference, cash.id, customerId],
    );

    for (const id of ids) {
      const p = byId.get(id)!;
      const q = qty.get(id)!;
      await client.query(
        `INSERT INTO sale_lines (sale_id, product_id, sku, name, variant, unit_price_millimes, quantity, line_total_millimes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sale.id, id, p.sku, p.name, p.variant, p.price_millimes, q, p.price_millimes * q],
      );
      if (p.track_stock) {
        const { rows: [upd] } = await client.query(
          'UPDATE products SET stock = stock - $1, updated_at = now() WHERE id = $2 RETURNING stock',
          [q * p.unit_quantity, id],
        );
        await client.query(
          `INSERT INTO stock_movements (product_id, delta, stock_after, reason, sale_id, user_id, unit)
           VALUES ($1, $2, $3, 'vente', $4, $5, $6)`,
          [id, -q * p.unit_quantity, upd.stock, sale.id, user.id, p.unit],
        );
      }
    }

    for (const l of links) {
      if (l.used > 0) await client.query('UPDATE product_categories SET drawn = drawn - $1 WHERE product_id = $2 AND category_id = $3', [l.used, l.product_id, l.category_id]);
    }
    // Un seul mouvement par catégorie, même si plusieurs produits de la vente la consomment.
    for (const k of consumed) {
      await client.query('UPDATE categories SET stock = $1 WHERE id = $2', [k.stock - k.need, k.id]);
      await client.query(
        `INSERT INTO stock_movements (category_id, delta, stock_after, reason, sale_id, user_id, unit) VALUES ($1, $2, $3, 'vente', $4, $5, $6)`,
        [k.id, -k.need, k.stock - k.need, sale.id, user.id, k.unit],
      );
    }

    if (customerId) await recordSale(client, { saleId: sale.id, customerId, total: totals.total, discount: req.discount, userId: user.id });

    const result = await loadSale(client, 'id', sale.id);
    await client.query('COMMIT');
    return { sale: result!, replayed: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(err, 'sales_idempotency_key_key')) {
      const sale = await loadSale(pool, 'idempotency_key', req.idempotencyKey);
      if (sale) return { sale, replayed: true };
    }
    if ((err as { code?: string }).code === '23514' && (err as { constraint?: string }).constraint === 'products_stock_non_negative') {
      throw new ApiError('INSUFFICIENT_STOCK', 'Stock insuffisant pour finaliser la vente.');
    }
    throw err;
  } finally {
    client.release();
  }
}
