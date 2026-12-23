import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  addDays, buildPlan, DAY_STATUSES, weekday, type LeaveKind, DEFAULT_PAYROLL, DEFAULT_SCHEDULE, SALARY_METHODS, scheduleMinutes, PAY_KINDS, planRange, summarizePay,
  type DayMark, type HrCorrection, type SalaryPayment, type PayEntry, type PayLeave, type PayOperation, type PayrollSettings, type PaySummary,
} from '@jarmonie/shared';
import type { AuthUser } from './auth.js';
import { requirePermission } from './auth.js';
import { isUniqueViolation, withTransaction, type Pool, type PoolClient } from './db.js';
import { ApiError } from './errors.js';

type Row = Record<string, any>;
type Db = Pool | PoolClient;

/** Au-delà, une arrivée sans départ est un départ oublié (même règle que le pointage). */
const STALE = `interval '16 hours'`;
const TZ = 'Africa/Tunis';
/** Jour civil à Tunis (UTC+1 toute l'année). */
const tunisDay = (iso: string | number) => new Date(new Date(iso).getTime() + 3600_000).toISOString().slice(0, 10);
/** Colonne date (AAAA-MM-JJ) : le pilote la rend en Date à minuit local, ou en texte. */
const isoDay = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10)
  : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

// ---------- Historique des corrections ----------
export type CorrectionAction = HrCorrection['action'];
const entrySnapshot = (r: Row | null | undefined) => r && { clockIn: iso(r.clock_in), clockOut: iso(r.clock_out) };

/** Trace d'une correction : jamais modifiée ni supprimée ensuite. */
export async function logCorrection(c: PoolClient, user: AuthUser, o: {
  employeeId: number; day: string; action: CorrectionAction; before?: object | null; after?: object | null; reason: string | null;
}) {
  await c.query(
    `INSERT INTO hr_corrections (employee_id, day, action, before, after, reason, user_id, user_name) VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8)`,
    [o.employeeId, o.day, o.action, o.before ? JSON.stringify(o.before) : null, o.after ? JSON.stringify(o.after) : null, o.reason, user.id, user.displayName],
  );
}
/** Trace d'un pointage ajouté, modifié ou supprimé (ligne time_entries avant et après). */
export async function logEntryChange(c: PoolClient, user: AuthUser, employeeId: number, before: Row | null, after: Row | null, reason: string | null) {
  const action: CorrectionAction = !before ? 'pointage_ajoute' : !after ? 'pointage_supprime' : 'pointage_modifie';
  const ref = (after ?? before)!;
  await logCorrection(c, user, { employeeId, day: tunisDay(ref.clock_in), action, before: entrySnapshot(before), after: entrySnapshot(after), reason });
}

// ---------- Journées et onglet Congés ----------
const LEAVE_ROW = `SELECT id, kind, note, user_id, to_char(from_day, 'YYYY-MM-DD') AS f, to_char(to_day, 'YYYY-MM-DD') AS t FROM leaves`;
const isLeaveKind = (s: string | null): s is LeaveKind => s === 'conge' || s === 'maladie' || s === 'absence';

/** Retire un jour d'une période : raccourcie, supprimée si elle ne durait qu'un jour, ou coupée en deux. */
async function cutLeave(c: PoolClient, l: Row, day: string) {
  if (l.f === day && l.t === day) await c.query('DELETE FROM leaves WHERE id = $1', [l.id]);
  else if (l.f === day) await c.query('UPDATE leaves SET from_day = $2::date WHERE id = $1', [l.id, addDays(day, 1)]);
  else if (l.t === day) await c.query('UPDATE leaves SET to_day = $2::date WHERE id = $1', [l.id, addDays(day, -1)]);
  else {
    await c.query('UPDATE leaves SET to_day = $2::date WHERE id = $1', [l.id, addDays(day, -1)]);
    await c.query(
      `INSERT INTO leaves (employee_id, kind, from_day, to_day, note, user_id, created_at)
       SELECT employee_id, kind, $2::date, $3::date, note, user_id, created_at FROM leaves WHERE id = $1`, [l.id, addDays(day, 1), l.t]);
  }
}

/** Jour travaillé suivant (dir = 1) ou précédent (dir = -1). */
const nextWorkDay = (day: string, dir: 1 | -1, workDays: number[]) => {
  for (let k = 1; k <= 7; k++) { const d = addDays(day, dir * k); if (workDays.includes(weekday(d))) return d; }
  return addDays(day, dir);
};

/**
 * Tient l'onglet Congés à jour quand une journée est modifiée depuis la fiche de paie (jours travaillés seulement).
 * Le jour quitte les périodes d'un autre type (sauf celles de `keep`) puis, pour Absent, Congé ou Malade, rejoint une période de ce type :
 * celle qui le touche est prolongée (les jours de repos entre les deux ne comptent pas), sinon une période d'un jour est créée.
 * Rend les types retirés de ce jour et si le jour a rejoint une période.
 */
export async function syncLeaveDay(c: PoolClient, o: {
  employeeId: number; day: string; kind: LeaveKind | null; keep?: LeaveKind[]; note: string | null; userId: number; workDays: number[];
}): Promise<{ removed: LeaveKind[]; added: boolean }> {
  const removed: LeaveKind[] = [];
  if (!o.workDays.includes(weekday(o.day))) return { removed, added: false };
  const { rows } = await c.query(`${LEAVE_ROW} WHERE employee_id = $1 AND $2::date BETWEEN from_day AND to_day ORDER BY from_day FOR UPDATE`, [o.employeeId, o.day]);
  for (const l of rows) {
    if (l.kind === o.kind || o.keep?.includes(l.kind)) continue;
    await cutLeave(c, l, o.day);
    removed.push(l.kind);
  }
  if (!o.kind || rows.some((l) => l.kind === o.kind)) return { removed, added: false };

  const prev = nextWorkDay(o.day, -1, o.workDays), next = nextWorkDay(o.day, 1, o.workDays);
  const { rows: near } = await c.query(
    `${LEAVE_ROW} WHERE employee_id = $1 AND kind = $2 AND ((to_day >= $3::date AND to_day < $4::date) OR (from_day > $4::date AND from_day <= $5::date))
     ORDER BY from_day FOR UPDATE`, [o.employeeId, o.kind, prev, o.day, next]);
  let before = near.find((l) => l.t < o.day), after = near.find((l) => l.f > o.day);
  // Prolonger ne doit jamais recouvrir une autre période (un jour de repos dans un autre congé, par exemple).
  const lo = before ? addDays(before.t, 1) : o.day, hi = after ? addDays(after.f, -1) : o.day;
  const { rows: [clash] } = await c.query(
    'SELECT 1 FROM leaves WHERE employee_id = $1 AND from_day <= $3::date AND to_day >= $2::date AND NOT (id = ANY($4::int[])) LIMIT 1',
    [o.employeeId, lo, hi, near.map((l) => l.id)]);
  if (clash) before = after = undefined;
  if (before && after) {
    await c.query('UPDATE leaves SET to_day = $2::date WHERE id = $1', [before.id, after.t]);
    await c.query('DELETE FROM leaves WHERE id = $1', [after.id]);
  } else if (before) await c.query('UPDATE leaves SET to_day = $2::date WHERE id = $1', [before.id, o.day]);
  else if (after) await c.query('UPDATE leaves SET from_day = $2::date WHERE id = $1', [after.id, o.day]);
  else {
    await c.query('INSERT INTO leaves (employee_id, kind, from_day, to_day, note, user_id) VALUES ($1, $2, $3::date, $3::date, $4, $5)',
      [o.employeeId, o.kind, o.day, o.note, o.userId]);
  }
  return { removed, added: true };
}

/**
 * Un pointage prouve la présence : la journée n'est plus Absent, Malade ou Repos, et elle quitte les absences et maladies de l'onglet Congés.
 * Un congé reste un congé (les heures y sont payées avec la majoration des congés).
 */
export async function markPresent(c: PoolClient, user: AuthUser, employeeId: number, day: string, reason: string) {
  const { rows: [mark] } = await c.query(
    `DELETE FROM attendance_days WHERE employee_id = $1 AND day = $2::date AND status NOT IN ('travaillee', 'conge') RETURNING status`, [employeeId, day]);
  const { workDays } = await getPayrollSettings(c);
  const { removed } = await syncLeaveDay(c, { employeeId, day, kind: null, keep: ['conge'], note: null, userId: user.id, workDays });
  const before = mark?.status ?? removed[0];
  if (before) {
    await logCorrection(c, user, { employeeId, day, action: 'qualification_retiree', before: { status: before }, after: null, reason });
  }
}

// ---------- Paramètres de paie ----------
const coef = z.number().int().min(1000, 'Coefficient : au moins × 1').max(5000, 'Coefficient : au plus × 5');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure attendue : HH:MM');
/**
 * Les heures par jour et le seuil hebdomadaire découlent des horaires et des jours travaillés :
 * 08:00 → 13:00 + 14:00 → 17:00 = 8 h par jour, × 6 jours = 48 h par semaine.
 */
const settingsSchema = z.object({
  schedule: z.object({ start: hhmm, breakStart: hhmm, breakEnd: hhmm, end: hhmm }).default(DEFAULT_SCHEDULE),
  weeksPerMonth: z.number().int().min(1).max(5).default(DEFAULT_PAYROLL.weeksPerMonth),
  workDays: z.array(z.number().int().min(1).max(7)).min(1, 'Choisissez au moins un jour travaillé').max(7)
    .transform((d) => [...new Set(d)].sort()),
  leaveCoef: coef,
  /** Absent (poste pas encore à jour) : × 1,5. */
  restCoef: coef.default(DEFAULT_PAYROLL.restCoef),
  deductSick: z.boolean().default(false),
  overtimeCoef: coef.nullable(),
}).transform((v, ctx) => {
  const { start, breakStart, breakEnd, end } = v.schedule;
  if (!(start < breakStart && breakStart <= breakEnd && breakEnd < end)) {
    ctx.addIssue({ code: 'custom', message: 'Horaires : l’arrivée, la pause puis le départ, dans l’ordre.' });
    return z.NEVER;
  }
  const minutes = scheduleMinutes(v.schedule);
  if (minutes % 60 !== 0 || minutes < 60 || minutes > 720) {
    ctx.addIssue({ code: 'custom', message: `Horaires : la journée doit faire un nombre d’heures entier (ici ${Math.floor(minutes / 60)} h ${minutes % 60} min).` });
    return z.NEVER;
  }
  const hoursPerDay = minutes / 60;
  return { ...v, hoursPerDay, weeklyHours: hoursPerDay * v.workDays.length } satisfies PayrollSettings;
});

export async function getPayrollSettings(db: Db): Promise<PayrollSettings> {
  const { rows } = await db.query(`SELECT value FROM settings WHERE key = 'payroll'`);
  const v = rows[0]?.value ?? {};
  return { ...DEFAULT_PAYROLL, ...v, schedule: { ...DEFAULT_SCHEDULE, ...(v.schedule ?? {}) } };
}

/**
 * Minutes travaillées en SQL, pause retirée (même règle que workedMinutes) : la pause du jour d'arrivée et du lendemain.
 * Les heures viennent des paramètres validés (HH:MM) : aucune donnée saisie librement n'entre dans la requête.
 */
export function workedSql(clockIn: string, clockOut: string, s: PayrollSettings['schedule']): string {
  const safe = (t: string) => { if (!/^\d{2}:\d{2}$/.test(t)) throw new Error('Horaire invalide'); return t; };
  const day = `(${clockIn} AT TIME ZONE '${TZ}')::date`;
  const brk = (k: number) => `greatest(0, extract(epoch FROM least(${clockOut}, (${day} + ${k} + time '${safe(s.breakEnd)}') AT TIME ZONE '${TZ}')
    - greatest(${clockIn}, (${day} + ${k} + time '${safe(s.breakStart)}') AT TIME ZONE '${TZ}')))`;
  return `greatest(0, floor((extract(epoch FROM ${clockOut} - ${clockIn}) - ${brk(0)} - ${brk(1)}) / 60))`;
}

// ---------- Données d'une période ----------
const rowToEntry = (r: Row): PayEntry => ({
  id: Number(r.id), day: r.day, clockIn: iso(r.clock_in)!, clockOut: iso(r.clock_out), minutes: r.minutes,
  forgotten: r.forgotten, corrected: r.corrected, note: r.note,
});
const OP_SELECT = `
  SELECT o.*, to_char(o.op_day, 'YYYY-MM-DD') AS d, to_char(o.period, 'YYYY-MM') AS p, r.id AS replaced_by_id
  FROM pay_operations o LEFT JOIN pay_operations r ON r.replaces_id = o.id`;
const rowToOp = (r: Row): PayOperation => ({
  id: r.id, employeeId: r.employee_id, kind: r.kind, amount: Number(r.amount_millimes), day: r.d, period: r.p, reason: r.reason,
  userName: r.user_name, createdAt: iso(r.created_at)!, replacesId: r.replaces_id, voidedAt: iso(r.voided_at), voidedBy: r.voided_by,
  voidReason: r.void_reason, replacedById: r.replaced_by_id,
});
const SALARY_SELECT = `SELECT s.*, to_char(s.period, 'YYYY-MM') AS p, to_char(s.paid_on, 'YYYY-MM-DD') AS d FROM salary_payments s`;
const rowToSalary = (r: Row): SalaryPayment => ({
  id: r.id, employeeId: r.employee_id, period: r.p, amount: Number(r.amount_millimes), paidOn: r.d, method: r.method, note: r.note,
  userName: r.user_name, createdAt: iso(r.created_at)!, voidedAt: iso(r.voided_at), voidedBy: r.voided_by, voidReason: r.void_reason,
});
const rowToCorrection = (r: Row): HrCorrection => ({
  id: Number(r.id), employeeId: r.employee_id, day: r.d, action: r.action, before: r.before, after: r.after, reason: r.reason,
  userName: r.user_name, createdAt: iso(r.created_at)!,
});

/** Pointages, congés et journées qualifiées des semaines entières qui touchent le mois, par employé. */
async function loadInputs(db: Db, employeeIds: number[], month: string) {
  const { from, to } = planRange(month);
  const [entries, leaves, marks] = await Promise.all([
    db.query(
      `SELECT t.id, t.employee_id, to_char((t.clock_in AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day, t.clock_in, t.clock_out, t.corrected, t.note,
              coalesce(floor(extract(epoch FROM t.clock_out - t.clock_in) / 60), 0)::int AS minutes,
              (t.forgotten OR (t.clock_out IS NULL AND t.clock_in <= now() - ${STALE})) AS forgotten
       FROM time_entries t
       WHERE t.employee_id = ANY($1::int[]) AND t.clock_in >= ($2::date)::timestamp AT TIME ZONE '${TZ}' AND t.clock_in < ($3::date + 1)::timestamp AT TIME ZONE '${TZ}'`,
      [employeeIds, from, to]),
    db.query(
      `SELECT employee_id, kind, to_char(from_day, 'YYYY-MM-DD') AS f, to_char(to_day, 'YYYY-MM-DD') AS t FROM leaves
       WHERE employee_id = ANY($1::int[]) AND from_day <= $3::date AND to_day >= $2::date`, [employeeIds, from, to]),
    db.query(
      `SELECT employee_id, to_char(day, 'YYYY-MM-DD') AS d, status, reason, user_name, updated_at FROM attendance_days
       WHERE employee_id = ANY($1::int[]) AND day BETWEEN $2::date AND $3::date`, [employeeIds, from, to]),
  ]);
  return (id: number) => ({
    entries: entries.rows.filter((r) => r.employee_id === id).map(rowToEntry),
    leaves: leaves.rows.filter((r) => r.employee_id === id).map((r): PayLeave => ({ kind: r.kind, fromDay: r.f, toDay: r.t })),
    marks: marks.rows.filter((r) => r.employee_id === id)
      .map((r): DayMark => ({ day: r.d, status: r.status, reason: r.reason, userName: r.user_name, updatedAt: iso(r.updated_at)! })),
  });
}

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois attendu : AAAA-MM');
const idParam = z.object({ id: z.coerce.number().int().positive() });
const reasonText = (label: string) => z.string().trim().min(1, `${label} obligatoire`).max(200);
const optText = z.string().trim().max(200).nullish().transform((v) => v || null);

const operationBody = z.object({
  amount: z.number().int().positive('Montant supérieur à 0').max(1_000_000_000),
  day: z.iso.date(),
  period: monthSchema,
  reason: optText,
});

const dayBody = z.object({
  employeeId: z.number().int().positive(),
  day: z.iso.date(),
  /** null : présence déduite du pointage. */
  status: z.enum(DAY_STATUSES).nullable(),
  /** Pointages de la journée après correction : avec id, modifié ; sans id, ajouté ; absent de la liste, supprimé. */
  entries: z.array(z.object({
    id: z.number().int().positive().optional(),
    clockIn: z.iso.datetime({ offset: true }),
    clockOut: z.iso.datetime({ offset: true }).nullable(),
  })).max(10),
  reason: reasonText('Motif de la correction'),
});

/** Paie (administrateur seulement) et planning des journées (responsable du personnel). */
export function registerPayroll(app: FastifyInstance, pool: Pool, auth: (req: FastifyRequest) => Promise<void>) {
  const today = () => tunisDay(Date.now());
  const employeeRow = async (db: Db, id: number, lock = false) => {
    const { rows: [e] } = await db.query(`SELECT * FROM employees WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!e) throw new ApiError('NOT_FOUND', 'Employé introuvable.');
    return e as Row;
  };

  const summaries = async (db: Db, employees: Row[], month: string, settings: PayrollSettings): Promise<PaySummary[]> => {
    if (!employees.length) return [];
    const ids = employees.map((e) => e.id as number);
    const [inputs, ops, paid] = await Promise.all([
      loadInputs(db, ids, month),
      db.query(`${OP_SELECT} WHERE o.employee_id = ANY($1::int[]) AND o.period = $2::date`, [ids, `${month}-01`]),
      db.query(`${SALARY_SELECT} WHERE s.employee_id = ANY($1::int[]) AND s.period = $2::date AND s.voided_at IS NULL`, [ids, `${month}-01`]),
    ]);
    const operations = ops.rows.map(rowToOp);
    return employees.map((e) => ({
      ...summarizePay({
        settings, period: month, operations,
        employee: { id: e.id, name: e.name, position: e.position, payType: e.pay_type, payRate: e.pay_rate_millimes === null ? null : Number(e.pay_rate_millimes) },
        weeks: buildPlan({ settings, period: month, today: today(), ...inputs(e.id) }),
        // Un jour sans pointage n'est retiré qu'à partir de l'embauche (sinon de la création de la fiche).
        startDay: e.hired_on ? isoDay(e.hired_on) : tunisDay(new Date(e.created_at).getTime()),
      }),
      paid: paid.rows.filter((r) => r.employee_id === e.id).map(rowToSalary)[0] ?? null,
    }));
  };

  // ---------- Paramètres ----------
  app.get('/hr/pay/settings', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    return { settings: await getPayrollSettings(pool) };
  });

  app.put('/hr/pay/settings', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const settings = settingsSchema.parse(req.body);
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('payroll', $1, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(settings)]);
    return { settings };
  });

  // ---------- Récapitulatifs ----------
  app.get('/hr/pay', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const { month } = z.object({ month: monthSchema }).parse(req.query);
    const settings = await getPayrollSettings(pool);
    const { from, to } = planRange(month);
    const { rows } = await pool.query(
      `SELECT e.* FROM employees e
       WHERE e.active OR EXISTS (SELECT 1 FROM time_entries t WHERE t.employee_id = e.id AND t.clock_in >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND t.clock_in < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}')
          OR EXISTS (SELECT 1 FROM pay_operations o WHERE o.employee_id = e.id AND o.period = $3::date)
          OR EXISTS (SELECT 1 FROM salary_payments s WHERE s.employee_id = e.id AND s.period = $3::date)
       ORDER BY e.name`, [from, to, `${month}-01`]);
    return { settings, summaries: await summaries(pool, rows, month, settings) };
  });

  app.get('/hr/pay/employees/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const { id } = idParam.parse(req.params);
    const { month } = z.object({ month: monthSchema }).parse(req.query);
    const e = await employeeRow(pool, id);
    const settings = await getPayrollSettings(pool);
    const [[summary], ops, pays] = await Promise.all([
      summaries(pool, [e], month, settings),
      pool.query(`${OP_SELECT} WHERE o.employee_id = $1 ORDER BY o.period DESC, o.created_at DESC, o.id DESC LIMIT 500`, [id]),
      pool.query(`${SALARY_SELECT} WHERE s.employee_id = $1 ORDER BY s.period DESC, s.created_at DESC LIMIT 100`, [id]),
    ]);
    return { settings, summary, operations: ops.rows.map(rowToOp), payments: pays.rows.map(rowToSalary) };
  });

  // ---------- Salaire payé ----------
  // Un seul paiement en vigueur par mois ; annulé, il reste visible avec sa raison.
  app.post('/hr/pay/salaries', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'pay.manage');
    const b = z.object({
      employeeId: z.number().int().positive(),
      period: monthSchema,
      amount: z.number().int().positive('Montant supérieur à 0').max(1_000_000_000),
      paidOn: z.iso.date(),
      method: z.enum(SALARY_METHODS),
      note: optText,
    }).parse(req.body);
    if (b.paidOn > today()) throw new ApiError('VALIDATION', 'La date du paiement ne peut pas être dans le futur.');
    try {
      const payment = await withTransaction(pool, async (c) => {
        await employeeRow(c, b.employeeId, true);
        const { rows: [r] } = await c.query(
          `INSERT INTO salary_payments (employee_id, period, amount_millimes, paid_on, method, note, user_id, user_name)
           VALUES ($1, $2::date, $3, $4::date, $5, $6, $7, $8) RETURNING id`,
          [b.employeeId, `${b.period}-01`, b.amount, b.paidOn, b.method, b.note, req.user.id, req.user.displayName]);
        return rowToSalary((await c.query(`${SALARY_SELECT} WHERE s.id = $1`, [r.id])).rows[0]);
      });
      return reply.status(201).send({ payment });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ApiError('CONFLICT', 'Le salaire de ce mois est déjà marqué comme payé : rechargez l’écran.');
      throw e;
    }
  });

  app.post('/hr/pay/salaries/:id/cancel', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: reasonText('Motif de l’annulation') }).parse(req.body);
    const { rows: [r] } = await pool.query(
      `UPDATE salary_payments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1 AND voided_at IS NULL RETURNING id`,
      [id, req.user.displayName, reason]);
    if (!r) throw new ApiError('NOT_FOUND', 'Paiement introuvable ou déjà annulé : rechargez l’écran.');
    return { payment: rowToSalary((await pool.query(`${SALARY_SELECT} WHERE s.id = $1`, [id])).rows[0]) };
  });

  // ---------- Mon salaire (chaque compte relié à une fiche employé, lecture seule) ----------
  app.get('/hr/pay/me', { onRequest: auth }, async (req) => {
    const { month } = z.object({ month: monthSchema }).parse(req.query);
    const { rows: [e] } = await pool.query('SELECT * FROM employees WHERE user_id = $1', [req.user.id]);
    if (!e) return { employee: null };
    const settings = await getPayrollSettings(pool);
    const [[summary], inputs, ops, pays] = await Promise.all([
      summaries(pool, [e], month, settings),
      loadInputs(pool, [e.id], month),
      pool.query(`${OP_SELECT} WHERE o.employee_id = $1 AND o.period = $2::date AND o.voided_at IS NULL ORDER BY o.op_day, o.id`, [e.id, `${month}-01`]),
      pool.query(`${SALARY_SELECT} WHERE s.employee_id = $1 AND s.voided_at IS NULL ORDER BY s.period DESC LIMIT 12`, [e.id]),
    ]);
    return {
      employee: { id: e.id, name: e.name, position: e.position },
      settings: { schedule: settings.schedule, weeklyHours: settings.weeklyHours },
      summary,
      weeks: buildPlan({ settings, period: month, today: today(), ...inputs(e.id) }),
      operations: ops.rows.map(rowToOp),
      payments: pays.rows.map(rowToSalary),
    };
  });

  // ---------- Primes et avances ----------
  const checkOperation = (kind: PayOperation['kind'], b: z.infer<typeof operationBody>) => {
    if (kind === 'prime' && !b.reason) throw new ApiError('VALIDATION', 'Indiquez le motif de la prime.');
    if (b.day > tunisDay(Date.now() + 86_400_000)) throw new ApiError('VALIDATION', 'La date ne peut pas être dans le futur.');
  };
  const insertOperation = async (c: PoolClient, user: AuthUser, employeeId: number, kind: PayOperation['kind'], b: z.infer<typeof operationBody>, replacesId: number | null) => {
    const { rows: [r] } = await c.query(
      `INSERT INTO pay_operations (employee_id, kind, amount_millimes, op_day, period, reason, user_id, user_name, replaces_id)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9) RETURNING id`,
      [employeeId, kind, b.amount, b.day, `${b.period}-01`, b.reason, user.id, user.displayName, replacesId]);
    return rowToOp((await c.query(`${OP_SELECT} WHERE o.id = $1`, [r.id])).rows[0]);
  };
  const lockOperation = async (c: PoolClient, id: number) => {
    const { rows: [o] } = await c.query('SELECT * FROM pay_operations WHERE id = $1 FOR UPDATE', [id]);
    if (!o) throw new ApiError('NOT_FOUND', 'Opération introuvable.');
    if (o.voided_at) throw new ApiError('CONFLICT', 'Cette opération est déjà annulée ou corrigée : rechargez l’écran.');
    return o as Row;
  };

  app.post('/hr/pay/operations', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'pay.manage');
    const b = operationBody.extend({ employeeId: z.number().int().positive(), kind: z.enum(PAY_KINDS) }).parse(req.body);
    checkOperation(b.kind, b);
    const operation = await withTransaction(pool, async (c) => {
      await employeeRow(c, b.employeeId, true);
      return insertOperation(c, req.user, b.employeeId, b.kind, b, null);
    });
    return reply.status(201).send({ operation });
  });

  // Correction : l'ancienne opération est annulée (avec la raison) et remplacée par une nouvelle, les deux restent visibles.
  app.put('/hr/pay/operations/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const { id } = idParam.parse(req.params);
    const b = operationBody.extend({ correction: reasonText('Motif de la correction') }).parse(req.body);
    try {
      return await withTransaction(pool, async (c) => {
        const old = await lockOperation(c, id);
        checkOperation(old.kind, b);
        await c.query(`UPDATE pay_operations SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1`,
          [id, req.user.displayName, `Corrigée : ${b.correction}`.slice(0, 200)]);
        return { operation: await insertOperation(c, req.user, old.employee_id, old.kind, b, id) };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'pay_operations_replaced_once')) throw new ApiError('CONFLICT', 'Cette opération vient d’être corrigée : rechargez l’écran.');
      throw e;
    }
  });

  app.post('/hr/pay/operations/:id/cancel', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'pay.manage');
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: reasonText('Motif de l’annulation') }).parse(req.body);
    return withTransaction(pool, async (c) => {
      await lockOperation(c, id);
      await c.query(`UPDATE pay_operations SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1`, [id, req.user.displayName, reason]);
      return { operation: rowToOp((await c.query(`${OP_SELECT} WHERE o.id = $1`, [id])).rows[0]) };
    });
  });

  // ---------- Planning et présence ----------
  app.get('/hr/plan', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const q = z.object({ employeeId: z.coerce.number().int().positive(), month: monthSchema }).parse(req.query);
    const e = await employeeRow(pool, q.employeeId);
    const settings = await getPayrollSettings(pool);
    const { from, to } = planRange(q.month);
    const [inputs, corrections] = await Promise.all([
      loadInputs(pool, [e.id], q.month),
      pool.query(
        `SELECT c.*, to_char(c.day, 'YYYY-MM-DD') AS d FROM hr_corrections c WHERE c.employee_id = $1 AND c.day BETWEEN $2::date AND $3::date
         ORDER BY c.created_at DESC, c.id DESC LIMIT 500`, [e.id, from, to]),
    ]);
    return {
      settings: { schedule: settings.schedule, workDays: settings.workDays, hoursPerDay: settings.hoursPerDay, weeklyHours: settings.weeklyHours },
      employee: { id: e.id, name: e.name, position: e.position, active: e.active },
      weeks: buildPlan({ settings, period: q.month, today: today(), ...inputs(e.id) }),
      corrections: corrections.rows.map(rowToCorrection),
    };
  });

  // Correction d'une journée en une fois : arrivées et départs, pointage oublié, qualification de la journée, un seul motif.
  app.put('/hr/days', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const b = dayBody.parse(req.body);
    if (b.day > today()) throw new ApiError('VALIDATION', 'Cette journée n’a pas encore eu lieu.');
    const now = Date.now();
    for (const x of b.entries) {
      const from = Date.parse(x.clockIn);
      const to = x.clockOut === null ? null : Date.parse(x.clockOut);
      if (tunisDay(from) !== b.day) throw new ApiError('VALIDATION', 'Chaque arrivée doit être le jour corrigé.');
      if (Math.max(from, to ?? 0) > now + 60_000) throw new ApiError('VALIDATION', 'Un pointage ne peut pas être dans le futur.');
      if (to !== null && to <= from) throw new ApiError('VALIDATION', 'Le départ doit être après l’arrivée.');
      if (to !== null && to - from > 24 * 3600_000) throw new ApiError('VALIDATION', 'Un pointage ne peut pas dépasser 24 heures.');
    }
    if (b.status && b.status !== 'travaillee' && b.entries.length) {
      throw new ApiError('VALIDATION', 'Une journée avec des heures pointées est une journée travaillée : retirez d’abord ses pointages.');
    }
    try {
      await withTransaction(pool, async (c) => {
        const e = await employeeRow(c, b.employeeId, true);
        const { rows: current } = await c.query(
          `SELECT * FROM time_entries WHERE employee_id = $1 AND (clock_in AT TIME ZONE '${TZ}')::date = $2::date ORDER BY clock_in`, [e.id, b.day]);
        let changes = 0;
        const kept = new Set(b.entries.map((x) => x.id).filter(Boolean));
        if (kept.size !== b.entries.filter((x) => x.id).length) throw new ApiError('VALIDATION', 'Pointage en double.');
        for (const id of kept) if (!current.some((r) => Number(r.id) === id)) throw new ApiError('CONFLICT', 'Un pointage de cette journée a changé : rechargez l’écran.');
        for (const r of current.filter((r) => !kept.has(Number(r.id)))) {
          await c.query('DELETE FROM time_entries WHERE id = $1', [r.id]);
          await logEntryChange(c, req.user, e.id, r, null, b.reason);
          changes++;
        }
        for (const x of b.entries) {
          const old = x.id ? current.find((r) => Number(r.id) === x.id)! : null;
          if (old && iso(old.clock_in) === iso(x.clockIn) && iso(old.clock_out) === iso(x.clockOut) && !old.forgotten) continue;
          const { rows: [after] } = old
            ? await c.query(
              `UPDATE time_entries SET clock_in = $2, clock_out = $3, note = $4, user_id = $5, corrected = true, forgotten = false WHERE id = $1 RETURNING *`,
              [old.id, x.clockIn, x.clockOut, b.reason, req.user.id])
            : await c.query(
              `INSERT INTO time_entries (employee_id, clock_in, clock_out, note, user_id, corrected) VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
              [e.id, x.clockIn, x.clockOut, b.reason, req.user.id]);
          await logEntryChange(c, req.user, e.id, old, after, b.reason);
          changes++;
        }
        const { rows: [clash] } = await c.query(
          `SELECT 1 FROM time_entries a JOIN time_entries b ON b.employee_id = a.employee_id AND b.id > a.id
           WHERE a.employee_id = $1 AND NOT a.forgotten AND NOT b.forgotten
             AND a.clock_in > ($2::date - 2)::timestamp AT TIME ZONE '${TZ}' AND b.clock_in > ($2::date - 2)::timestamp AT TIME ZONE '${TZ}'
             AND a.clock_in < coalesce(b.clock_out, 'infinity') AND b.clock_in < coalesce(a.clock_out, 'infinity') LIMIT 1`, [e.id, b.day]);
        if (clash) throw new ApiError('CONFLICT', 'Deux pointages de la même personne se chevauchent : vérifiez les heures.');

        const { rows: [mark] } = await c.query('SELECT status FROM attendance_days WHERE employee_id = $1 AND day = $2::date FOR UPDATE', [e.id, b.day]);
        if ((mark?.status ?? null) !== b.status) {
          if (b.status) {
            await c.query(
              `INSERT INTO attendance_days (employee_id, day, status, reason, user_id, user_name) VALUES ($1, $2::date, $3, $4, $5, $6)
               ON CONFLICT (employee_id, day) DO UPDATE SET status = EXCLUDED.status, reason = EXCLUDED.reason, user_id = EXCLUDED.user_id,
                 user_name = EXCLUDED.user_name, updated_at = now()`, [e.id, b.day, b.status, b.reason, req.user.id, req.user.displayName]);
          } else await c.query('DELETE FROM attendance_days WHERE employee_id = $1 AND day = $2::date', [e.id, b.day]);
          await logCorrection(c, req.user, {
            employeeId: e.id, day: b.day, action: b.status ? 'journee_qualifiee' : 'qualification_retiree',
            before: mark ? { status: mark.status } : null, after: b.status ? { status: b.status } : null, reason: b.reason,
          });
          changes++;
        }
        // Onglet Congés tenu à jour : Absent, Congé ou Malade y figurent ; Présent ou Repos en retire le jour (un congé travaillé reste un congé).
        const { workDays } = await getPayrollSettings(c);
        const sync = await syncLeaveDay(c, {
          employeeId: e.id, day: b.day, kind: isLeaveKind(b.status) ? b.status : null,
          keep: b.status === null || b.status === 'travaillee' ? ['conge'] : [], note: b.reason, userId: req.user.id, workDays,
        });
        if (sync.removed.length || sync.added) changes++;
        if (!changes) throw new ApiError('VALIDATION', 'Aucune modification à enregistrer.');
      });
    } catch (err) {
      if (isUniqueViolation(err, 'time_entries_single_open')) throw new ApiError('CONFLICT', 'Cette personne a déjà un pointage en cours.');
      throw err;
    }
    return { ok: true };
  });
}
