import type { CashMovement, CashReport, CashSession } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';

type Db = Pool | PoolClient;
type Row = Record<string, any>;

/** Totaux d'une session, calculés uniquement à partir des ventes et mouvements enregistrés. */
const SESSION_SELECT = `
  SELECT cs.*, uo.display_name AS opened_by_name, uc.display_name AS closed_by_name,
         coalesce(v.count, 0)::int AS sales_count,
         coalesce(v.total, 0)::bigint AS sales_total,
         coalesce(v.cash, 0)::bigint AS cash_sales,
         coalesce(v.card, 0)::bigint AS card_sales,
         coalesce(v.discounts, 0)::bigint AS discounts,
         coalesce(m.cash_in, 0)::bigint AS cash_in,
         coalesce(m.cash_out, 0)::bigint AS cash_out,
         coalesce(r.count, 0)::int AS refunds_count,
         coalesce(r.cash, 0)::bigint AS cash_refunds,
         coalesce(r.card, 0)::bigint AS card_refunds
  FROM cash_sessions cs
  JOIN users uo ON uo.id = cs.opened_by
  LEFT JOIN users uc ON uc.id = cs.closed_by
  LEFT JOIN LATERAL (
    SELECT count(*) AS count, sum(total_millimes) AS total, sum(discount_millimes) AS discounts,
           sum(total_millimes) FILTER (WHERE payment_method = 'especes') AS cash,
           sum(total_millimes) FILTER (WHERE payment_method = 'carte') AS card
    FROM sales WHERE cash_session_id = cs.id
  ) v ON true
  LEFT JOIN LATERAL (
    SELECT sum(amount_millimes) FILTER (WHERE kind = 'entree') AS cash_in,
           sum(amount_millimes) FILTER (WHERE kind = 'sortie') AS cash_out
    FROM cash_movements WHERE cash_session_id = cs.id
  ) m ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS count, sum(amount_millimes) FILTER (WHERE method = 'especes') AS cash,
           sum(amount_millimes) FILTER (WHERE method = 'carte') AS card
    FROM sale_returns WHERE cash_session_id = cs.id
  ) r ON true`;

const n = (v: unknown) => Number(v ?? 0);

export function rowToCashSession(r: Row): CashSession {
  const expectedLive = n(r.opening_float_millimes) + n(r.cash_sales) + n(r.cash_in) - n(r.cash_out) - n(r.cash_refunds);
  const closed = !!r.closed_at;
  const expected = closed ? n(r.expected_cash_millimes) : expectedLive;
  const counted = closed ? n(r.counted_cash_millimes) : null;
  return {
    id: r.id,
    status: closed ? 'cloturee' : 'ouverte',
    openedAt: new Date(r.opened_at).toISOString(),
    openedBy: r.opened_by_name,
    closedAt: closed ? new Date(r.closed_at).toISOString() : null,
    closedBy: r.closed_by_name ?? null,
    openingFloat: n(r.opening_float_millimes),
    salesCount: r.sales_count,
    salesTotal: n(r.sales_total),
    cashSales: n(r.cash_sales),
    cardSales: n(r.card_sales),
    discounts: n(r.discounts),
    cashIn: n(r.cash_in),
    cashOut: n(r.cash_out),
    refundsCount: r.refunds_count,
    cashRefunds: n(r.cash_refunds),
    cardRefunds: n(r.card_refunds),
    expectedCash: expected,
    countedCash: counted,
    difference: counted === null ? null : counted - expected,
    note: r.note ?? null,
  };
}

export async function loadCashSession(db: Db, id: number | 'open'): Promise<CashSession | null> {
  const { rows } = id === 'open'
    ? await db.query(`${SESSION_SELECT} WHERE cs.closed_at IS NULL`)
    : await db.query(`${SESSION_SELECT} WHERE cs.id = $1`, [id]);
  return rows[0] ? rowToCashSession(rows[0]) : null;
}

export async function listCashSessions(db: Db, limit: number): Promise<CashSession[]> {
  const { rows } = await db.query(`${SESSION_SELECT} ORDER BY cs.opened_at DESC LIMIT $1`, [limit]);
  return rows.map(rowToCashSession);
}

export async function loadCashMovements(db: Db, sessionId: number): Promise<CashMovement[]> {
  const { rows } = await db.query(
    `SELECT m.*, u.display_name FROM cash_movements m JOIN users u ON u.id = m.user_id
     WHERE m.cash_session_id = $1 ORDER BY m.created_at DESC, m.id DESC`,
    [sessionId],
  );
  return rows.map((r) => ({
    id: Number(r.id), kind: r.kind, amount: n(r.amount_millimes), reason: r.reason,
    userName: r.display_name, createdAt: new Date(r.created_at).toISOString(),
  }));
}

/** Rapport de session (rapport Z une fois la caisse clôturée). */
export async function cashReport(db: Db, id: number): Promise<CashReport | null> {
  const session = await loadCashSession(db, id);
  if (!session) return null;
  // Requêtes séquentielles : `db` peut être un client de transaction (pas de requêtes concurrentes).
  const movements = await loadCashMovements(db, id);
  const cashiers = await db.query(
    `SELECT u.display_name AS name, count(*)::int AS count, sum(s.total_millimes)::bigint AS total
     FROM sales s JOIN users u ON u.id = s.cashier_id WHERE s.cash_session_id = $1
     GROUP BY u.display_name ORDER BY total DESC`,
    [id],
  );
  const products = await db.query(
    `SELECT l.name, l.variant, sum(l.quantity)::int AS quantity, sum(l.line_total_millimes)::bigint AS total
     FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE s.cash_session_id = $1
     GROUP BY l.name, l.variant ORDER BY total DESC, quantity DESC LIMIT 10`,
    [id],
  );
  return {
    session,
    movements,
    byCashier: cashiers.rows.map((r) => ({ name: r.name, count: r.count, total: n(r.total) })),
    topProducts: products.rows.map((r) => ({ name: r.name, variant: r.variant, quantity: r.quantity, total: n(r.total) })),
  };
}
