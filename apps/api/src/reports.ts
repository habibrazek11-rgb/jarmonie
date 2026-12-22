import type { RevenueReport } from '@jarmonie/shared';
import type { Pool } from './db.js';

const n = (v: unknown) => Number(v ?? 0);
const TZ = `'Africa/Tunis'`;
/** Bornes [from, to] (dates locales de Tunis, incluses) converties en instants. */
const RANGE = `s.created_at >= ($1::date)::timestamp AT TIME ZONE ${TZ} AND s.created_at < ($2::date + 1)::timestamp AT TIME ZONE ${TZ}`;

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export async function revenueReport(pool: Pool, from: string, to: string): Promise<RevenueReport> {
  const span = daysBetween(from, to);
  const prevTo = shiftDays(from, -1);
  const prevFrom = shiftDays(from, -span);
  const p = [from, to];

  const [summary, previous, daily, hourly, byCategory, top, cashiers, moves, refunds] = await Promise.all([
    pool.query(
      `SELECT count(*)::int AS count, coalesce(sum(total_millimes),0)::bigint AS total,
              coalesce(sum(discount_millimes),0)::bigint AS discounts,
              coalesce(sum(total_millimes) FILTER (WHERE payment_method='especes'),0)::bigint AS cash,
              coalesce(sum(total_millimes) FILTER (WHERE payment_method='carte'),0)::bigint AS card,
              coalesce((SELECT sum(l.quantity) FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE ${RANGE}),0)::int AS items
       FROM sales s WHERE ${RANGE}`,
      p,
    ),
    pool.query(`SELECT count(*)::int AS count, coalesce(sum(total_millimes),0)::bigint AS total FROM sales s WHERE ${RANGE}`, [prevFrom, prevTo]),
    pool.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(v.total,0)::bigint AS total, coalesce(v.count,0)::int AS count,
              coalesce(v.cash,0)::bigint AS cash, coalesce(v.card,0)::bigint AS card
       FROM generate_series($1::date, $2::date, interval '1 day') d
       LEFT JOIN (
         SELECT (s.created_at AT TIME ZONE ${TZ})::date AS day, sum(total_millimes) AS total, count(*) AS count,
                sum(total_millimes) FILTER (WHERE payment_method='especes') AS cash,
                sum(total_millimes) FILTER (WHERE payment_method='carte') AS card
         FROM sales s WHERE ${RANGE} GROUP BY 1
       ) v ON v.day = d::date
       ORDER BY d`,
      p,
    ),
    pool.query(
      `SELECT extract(hour FROM s.created_at AT TIME ZONE ${TZ})::int AS hour, sum(total_millimes)::bigint AS total, count(*)::int AS count
       FROM sales s WHERE ${RANGE} GROUP BY 1 ORDER BY 1`,
      p,
    ),
    pool.query(
      `SELECT coalesce(c.name, 'Sans matière première') AS name, c.color, sum(l.line_total_millimes)::bigint AS total, sum(l.quantity)::int AS quantity
       FROM sale_lines l JOIN sales s ON s.id = l.sale_id
       LEFT JOIN products pr ON pr.id = l.product_id LEFT JOIN categories c ON c.id = pr.category_id
       WHERE ${RANGE} GROUP BY c.name, c.color ORDER BY total DESC`,
      p,
    ),
    pool.query(
      `SELECT l.name, l.variant, sum(l.quantity)::int AS quantity, sum(l.line_total_millimes)::bigint AS total
       FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE ${RANGE}
       GROUP BY l.name, l.variant ORDER BY total DESC, quantity DESC LIMIT 10`,
      p,
    ),
    pool.query(
      `SELECT u.display_name AS name, count(*)::int AS count, sum(s.total_millimes)::bigint AS total
       FROM sales s JOIN users u ON u.id = s.cashier_id WHERE ${RANGE} GROUP BY u.display_name ORDER BY total DESC`,
      p,
    ),
    pool.query(
      `SELECT coalesce(sum(amount_millimes) FILTER (WHERE kind='entree'),0)::bigint AS cash_in,
              coalesce(sum(amount_millimes) FILTER (WHERE kind='sortie'),0)::bigint AS cash_out
       FROM cash_movements s WHERE ${RANGE}`,
      p,
    ),
    pool.query(`SELECT count(*)::int AS count, coalesce(sum(amount_millimes),0)::bigint AS total FROM sale_returns s WHERE ${RANGE}`, p),
  ]);

  const s = summary.rows[0];
  return {
    from,
    to,
    summary: {
      count: s.count,
      total: n(s.total),
      discounts: n(s.discounts),
      cash: n(s.cash),
      card: n(s.card),
      items: s.items,
      averageBasket: s.count ? Math.round(n(s.total) / s.count) : 0,
      refunds: n(refunds.rows[0].total),
      refundsCount: refunds.rows[0].count,
    },
    previous: { count: previous.rows[0].count, total: n(previous.rows[0].total) },
    daily: daily.rows.map((r) => ({ day: r.day, total: n(r.total), count: r.count, cash: n(r.cash), card: n(r.card) })),
    hourly: hourly.rows.map((r) => ({ hour: r.hour, total: n(r.total), count: r.count })),
    byCategory: byCategory.rows.map((r) => ({ name: r.name, color: r.color ?? null, total: n(r.total), quantity: r.quantity })),
    topProducts: top.rows.map((r) => ({ name: r.name, variant: r.variant, quantity: r.quantity, total: n(r.total) })),
    byCashier: cashiers.rows.map((r) => ({ name: r.name, count: r.count, total: n(r.total) })),
    cashMovements: { in: n(moves.rows[0].cash_in), out: n(moves.rows[0].cash_out) },
  };
}
