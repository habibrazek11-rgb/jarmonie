import { DEFAULT_CLUB_SETTINGS, formatAmount, pointsBlocks, pointsOf, type ClubSettings, type Discount, type Millimes, type SaleClub, type Totals } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { ApiError } from './errors.js';

/** Points et paliers : tout ce qu'une vente ou un retour change pour le client. La ligne du client doit être verrouillée. */

type Db = Pool | PoolClient;

export async function getClubSettings(db: Db): Promise<ClubSettings> {
  const { rows } = await db.query(`SELECT value FROM settings WHERE key = 'club'`);
  return { ...DEFAULT_CLUB_SETTINGS, ...(rows[0]?.value ?? {}) };
}

/** Une vente ou un retour à la fois par client : points et paliers restent exacts même avec plusieurs caisses. */
export async function lockCustomer(c: PoolClient, id: number, erased = false): Promise<Record<string, any>> {
  const { rows: [r] } = await c.query('SELECT * FROM customers WHERE id = $1 FOR NO KEY UPDATE', [id]);
  if (!r || (r.erased_at && !erased)) throw new ApiError('NOT_FOUND', 'Fiche client introuvable : elle a peut-être été effacée.');
  return r;
}

export async function balanceOf(db: Db, customerId: number): Promise<Millimes> {
  const { rows: [r] } = await db.query('SELECT coalesce(sum(delta_millimes), 0)::bigint AS n FROM club_points WHERE customer_id = $1', [customerId]);
  return r.n;
}

type ClubDiscount = Extract<Discount, { type: 'points' | 'reward' }>;
export const isClubDiscount = (d: Discount): d is ClubDiscount => d.type === 'points' || d.type === 'reward';

/** Vérifie une remise du Club et renvoie son libellé sur le ticket. */
export async function checkClubDiscount(c: PoolClient, customerId: number | null, d: ClubDiscount, totals: Totals): Promise<string> {
  if (!customerId) throw new ApiError('VALIDATION', 'Choisissez d’abord le client du Club.');
  if (d.type === 'points') {
    const s = await getClubSettings(c);
    const blocks = d.value / s.pointsValue;
    if (!Number.isInteger(blocks) || blocks < 1 || blocks > pointsBlocks(await balanceOf(c, customerId), s, totals.subtotal)) {
      throw new ApiError('DISCOUNT_NOT_ALLOWED', 'Le solde de points ne permet plus cette remise : vérifiez le total avant d’encaisser.');
    }
    return `Club : ${pointsOf(blocks * s.pointsBlock)} points`;
  }
  const { rows: [r] } = await c.query('SELECT * FROM club_rewards WHERE id = $1 AND customer_id = $2 FOR UPDATE', [d.rewardId, customerId]);
  if (!r || !['validee', 'proposee'].includes(r.status) || r.kind !== d.mode || r.value !== d.value) {
    throw new ApiError('DISCOUNT_NOT_ALLOWED', r?.status === 'utilisee' ? 'Cette récompense a déjà été utilisée.' : 'Cette récompense n’est plus disponible.');
  }
  return `Club : ${r.label}`;
}

/** Vente payée : points gagnés, remise ou récompense utilisée, paliers atteints. */
export async function recordSale(c: PoolClient, x: { saleId: number; customerId: number; total: Millimes; discount: Discount; userId: number }) {
  if (x.discount.type === 'points') {
    const s = await getClubSettings(c);
    await addPoints(c, { ...x, kind: 'remise', delta: -(x.discount.value / s.pointsValue) * s.pointsBlock, note: `Remise de ${formatAmount(x.discount.value)} TND` });
  }
  if (x.discount.type === 'reward') {
    const { rows: [r] } = await c.query('SELECT threshold_millimes, label FROM club_rewards WHERE id = $1', [x.discount.rewardId]);
    await chargeReward(c, { ...x, threshold: r.threshold_millimes, label: r.label });
    await c.query(`UPDATE club_rewards SET status = 'utilisee', used_by = $1, used_at = now(), used_sale_id = $2 WHERE id = $3`, [x.userId, x.saleId, x.discount.rewardId]);
  }
  if (x.total > 0) await addPoints(c, { ...x, kind: 'achat', delta: x.total });
  await refreshRewards(c, x.customerId, x.saleId);
}

/** Retour : points repris, paliers recalculés ; ticket entièrement retourné : remise ou récompense rendue au client. */
export async function recordReturn(c: PoolClient, x: { saleId: number; returnId: number; customerId: number; amount: Millimes; full: boolean; userId: number }) {
  if (x.amount > 0) await addPoints(c, { ...x, kind: 'retour', delta: -x.amount });
  if (x.full) {
    const { rows: [used] } = await c.query(`SELECT coalesce(sum(delta_millimes), 0)::bigint AS n FROM club_points WHERE sale_id = $1 AND kind = 'remise'`, [x.saleId]);
    if (used.n < 0) await addPoints(c, { ...x, kind: 'annulation', delta: -used.n });
    await c.query(`UPDATE club_rewards SET status = 'validee', used_by = NULL, used_at = NULL, used_sale_id = NULL WHERE used_sale_id = $1 AND status = 'utilisee'`, [x.saleId]);
  }
  await refreshRewards(c, x.customerId, null);
}

/** Cadeau reçu : les points qui l'ont fait gagner sont retirés (300 DT d'achats = 300 points), sans jamais passer sous zéro. */
export async function chargeReward(c: PoolClient, x: { customerId: number; saleId?: number; userId: number; threshold: Millimes; label: string }): Promise<Millimes> {
  const taken = Math.max(0, Math.min(x.threshold, await balanceOf(c, x.customerId)));
  if (taken > 0) await addPoints(c, { ...x, kind: 'remise', delta: -taken, note: `Cadeau : ${x.label}` });
  return taken;
}

async function addPoints(c: PoolClient, x: { customerId: number; kind: string; delta: Millimes; saleId?: number; returnId?: number; userId: number; note?: string }) {
  await c.query(
    'INSERT INTO club_points (customer_id, kind, delta_millimes, sale_id, return_id, user_id, note) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [x.customerId, x.kind, x.delta, x.saleId ?? null, x.returnId ?? null, x.userId, x.note ?? null],
  );
}

/** Cumul net (retours déduits) des ventes d'un client après une vente donnée et depuis un instant. */
async function netSince(c: PoolClient, customerId: number, afterSale: number, until: Date | null, days: number): Promise<Millimes> {
  const { rows: [r] } = await c.query(
    `SELECT coalesce(sum(total_millimes - refunded_millimes), 0)::bigint AS n FROM sales
     WHERE customer_id = $1 AND id > $2 AND created_at >= coalesce($3::timestamptz, now()) - make_interval(days => $4)`,
    [customerId, afterSale, until, days],
  );
  return r.n;
}

async function refreshRewards(c: PoolClient, customerId: number, saleId: number | null) {
  // 1. Récompenses en cours : le palier est-il toujours atteint ?
  const { rows: open } = await c.query(
    `SELECT r.*, coalesce((SELECT max(p.sale_id) FROM club_rewards p WHERE p.customer_id = r.customer_id AND p.tier_id = r.tier_id
                           AND p.cycle < r.cycle AND NOT p.auto_cancelled), 0)::bigint AS previous_sale
     FROM club_rewards r WHERE r.customer_id = $1 AND r.status IN ('signalee', 'validee', 'proposee')`, [customerId],
  );
  for (const r of open) {
    const below = (await netSince(c, customerId, r.previous_sale, r.reached_at, r.days)) < r.threshold_millimes;
    if (below && r.status === 'signalee') {
      // Pas encore validée : retirée, et signalée de nouveau si le palier est vraiment atteint plus tard.
      await c.query(
        `UPDATE club_rewards SET status = 'annulee', auto_cancelled = true, cancelled_at = now(), cancel_reason = 'Retour : le palier n’est plus atteint' WHERE id = $1`, [r.id],
      );
    } else if (below !== r.under_threshold) await c.query('UPDATE club_rewards SET under_threshold = $1 WHERE id = $2', [below, r.id]);
  }
  if (!saleId) return;

  // 2. Paliers que cette vente fait atteindre, jamais deux fois pour les mêmes achats.
  const { rows: tiers } = await c.query('SELECT * FROM club_tiers WHERE active ORDER BY threshold_millimes, id');
  for (const t of tiers) {
    const { rows: [last] } = await c.query(
      'SELECT cycle, sale_id FROM club_rewards WHERE customer_id = $1 AND tier_id = $2 AND NOT auto_cancelled ORDER BY cycle DESC LIMIT 1', [customerId, t.id],
    );
    if (last && !t.repeatable) continue;
    const net = await netSince(c, customerId, last?.sale_id ?? 0, null, t.days);
    if (net < t.threshold_millimes) continue;
    await c.query(
      `INSERT INTO club_rewards (customer_id, tier_id, cycle, tier_name, threshold_millimes, days, sale_id, net_millimes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [customerId, t.id, (last?.cycle ?? 0) + 1, t.name, t.threshold_millimes, t.days, saleId, net],
    );
  }
}

/** Ce que le ticket affiche du Club, tel qu'au moment de la vente. */
export async function saleClub(db: Db, saleId: number, customerId: number): Promise<SaleClub> {
  const { rows: [r] } = await db.query(
    `SELECT c.first_name,
            (SELECT coalesce(sum(p.delta_millimes), 0) FROM club_points p WHERE p.customer_id = c.id AND p.created_at <= s.created_at)::bigint AS balance,
            (SELECT coalesce(sum(p.delta_millimes), 0) FROM club_points p WHERE p.sale_id = s.id AND p.kind = 'achat')::bigint AS bought,
            (SELECT coalesce(json_agg(w.tier_name ORDER BY w.threshold_millimes), '[]') FROM club_rewards w WHERE w.sale_id = s.id) AS reached
     FROM sales s JOIN customers c ON c.id = $2 WHERE s.id = $1`, [saleId, customerId],
  );
  const after = pointsOf(r.balance);
  return { customerId, firstName: r.first_name, earned: after - pointsOf(r.balance - r.bought), points: Math.max(0, after), reached: r.reached };
}
