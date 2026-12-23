import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can, LEAVE_KINDS, type BoardEmployee, type Employee, type HrAccount, type Leave, type MonthRow, type TimeEntry } from '@jarmonie/shared';
import { hashPassword, requirePermission, verifyPassword } from './auth.js';
import { isUniqueViolation, withTransaction, type Pool, type PoolClient } from './db.js';
import { ApiError } from './errors.js';
import { getPayrollSettings, logEntryChange, markPresent, workedSql } from './payroll.js';

type Schedule = Awaited<ReturnType<typeof getPayrollSettings>>['schedule'];
const scheduleOf = async (db: Pool | PoolClient) => (await getPayrollSettings(db)).schedule;

type Row = Record<string, any>;

/** Au-delà, l'arrivée est considérée comme un départ oublié. */
const STALE = `interval '16 hours'`;
const TODAY = `(now() AT TIME ZONE 'Africa/Tunis')::date`;
const MAX_PIN_FAILURES = 5;
const PIN_LOCK_MS = 5 * 60_000;

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

const EMPLOYEE_SELECT = `SELECT e.*, to_char(e.hired_on, 'YYYY-MM-DD') AS hired_day, u.username FROM employees e LEFT JOIN users u ON u.id = e.user_id`;
const rowToEmployee = (r: Row): Employee => ({
  id: r.id, userId: r.user_id, username: r.username, name: r.name, position: r.position, phone: r.phone, hiredOn: r.hired_day, payType: r.pay_type,
  payRate: r.pay_rate_millimes, hasPin: !!r.pin_hash, active: r.active, note: r.note,
});

/** Pointages avec leurs minutes travaillées, pause de midi retirée (horaires des paramètres de paie). */
const entrySelect = (s: Schedule) => `
  SELECT t.*, coalesce(${workedSql('t.clock_in', 't.clock_out', s)}, 0)::int AS minutes, e.name AS employee_name, u.display_name AS user_name
  FROM time_entries t JOIN employees e ON e.id = t.employee_id LEFT JOIN users u ON u.id = t.user_id`;
const rowToEntry = (r: Row): TimeEntry => ({
  id: r.id, employeeId: r.employee_id, employeeName: r.employee_name, clockIn: iso(r.clock_in)!, clockOut: iso(r.clock_out),
  forgotten: r.forgotten, corrected: r.corrected, minutes: r.minutes, note: r.note, userName: r.user_name,
});

const LEAVE_SELECT = `
  SELECT l.*, to_char(l.from_day, 'YYYY-MM-DD') AS f, to_char(l.to_day, 'YYYY-MM-DD') AS t, e.name AS employee_name
  FROM leaves l JOIN employees e ON e.id = l.employee_id`;
const rowToLeave = (r: Row): Leave => ({ id: r.id, employeeId: r.employee_id, employeeName: r.employee_name, kind: r.kind, fromDay: r.f, toDay: r.t, note: r.note });

const idParam = z.object({ id: z.coerce.number().int().positive() });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois attendu : AAAA-MM');
const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const employeeBody = z.object({
  /** Compte de l'application : donne son nom à la fiche. Absent : inchangé. null : sans compte. */
  userId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1, 'Nom obligatoire').max(80),
  position: text(60),
  phone: text(40),
  hiredOn: z.iso.date().nullish().transform((v) => v ?? null),
  payType: z.enum(['heure', 'mois']).default('heure'),
  payRate: z.number().int().min(0).max(1_000_000_000).nullish().transform((v) => v ?? null),
  active: z.boolean().default(true),
  note: text(300),
  /** Absent : code inchangé. null : code retiré. */
  pin: z.string().regex(/^\d{4,6}$/, 'Code de pointage : 4 à 6 chiffres').nullable().optional(),
});
const entryBody = z.object({
  employeeId: z.number().int().positive(),
  clockIn: z.iso.datetime({ offset: true }),
  clockOut: z.iso.datetime({ offset: true }).nullable(),
  note: text(200),
});
const leaveBody = z.object({
  employeeId: z.number().int().positive(),
  kind: z.enum(LEAVE_KINDS),
  fromDay: z.iso.date(),
  toDay: z.iso.date(),
  note: text(200),
});

/** Personnel : pointage (tous les comptes, avec un code personnel), employés, corrections, congés et récapitulatif du mois. */
export function registerHr(app: FastifyInstance, pool: Pool, auth: (req: FastifyRequest) => Promise<void>) {
  /** Essais de code par employé : un code à 4 chiffres ne doit pas pouvoir être deviné par essais répétés. */
  const attempts = new Map<number, { count: number; until: number }>();

  const lockEmployee = async (c: PoolClient, id: number) => {
    const { rows: [e] } = await c.query('SELECT * FROM employees WHERE id = $1 FOR UPDATE', [id]);
    if (!e) throw new ApiError('NOT_FOUND', 'Employé introuvable.');
    return e as Row;
  };

  // ---------- Pointage ----------
  const board = async (): Promise<BoardEmployee[]> => {
    const sched = await scheduleOf(pool);
    const { rows } = await pool.query(
      `SELECT e.id, e.name, e.position, e.pin_hash IS NOT NULL AS has_pin,
              (SELECT t.clock_in FROM time_entries t
                WHERE t.employee_id = e.id AND t.clock_out IS NULL AND NOT t.forgotten AND t.clock_in > now() - ${STALE}) AS open_since,
              (SELECT max(t.clock_in) FROM time_entries t
                WHERE t.employee_id = e.id AND t.clock_out IS NULL AND (t.forgotten OR t.clock_in <= now() - ${STALE})) AS forgotten_since,
              (SELECT coalesce(sum(${workedSql('t.clock_in', 'coalesce(t.clock_out, now())', sched)}), 0)::int FROM time_entries t
                WHERE t.employee_id = e.id AND NOT t.forgotten AND (t.clock_in AT TIME ZONE 'Africa/Tunis')::date = ${TODAY}
                  AND (t.clock_out IS NOT NULL OR t.clock_in > now() - ${STALE})) AS minutes,
              (SELECT l.kind FROM leaves l WHERE l.employee_id = e.id AND ${TODAY} BETWEEN l.from_day AND l.to_day LIMIT 1) AS leave
       FROM employees e WHERE e.active ORDER BY e.name`,
    );
    return rows.map((r) => ({
      id: r.id, name: r.name, position: r.position, hasPin: r.has_pin, openSince: iso(r.open_since),
      forgottenSince: iso(r.forgotten_since), todayMinutes: r.minutes, leave: r.leave,
    }));
  };

  app.get('/hr/board', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.clock');
    return { employees: await board() };
  });

  const checkPin = async (employeeId: number, pin: string) => {
    const a = attempts.get(employeeId);
    const count = a && a.until > Date.now() ? a.count : 0;
    if (count >= MAX_PIN_FAILURES) {
      throw new ApiError('CONFLICT', 'Trop de codes erronés : réessayez dans 5 minutes ou demandez au responsable.');
    }
    // Compté avant toute attente : des essais simultanés ne contournent pas la limite.
    attempts.set(employeeId, { count: count + 1, until: Date.now() + PIN_LOCK_MS });
    const { rows: [e] } = await pool.query('SELECT pin_hash FROM employees WHERE id = $1 AND active', [employeeId]);
    if (!e) throw new ApiError('NOT_FOUND', 'Employé introuvable.');
    if (!e.pin_hash) throw new ApiError('VALIDATION', 'Aucun code de pointage : demandez au responsable d’en créer un.');
    if (!(await verifyPassword(pin, e.pin_hash))) throw new ApiError('VALIDATION', 'Code de pointage incorrect.');
    attempts.delete(employeeId);
  };

  // Le sens (arrivée ou départ) est demandé explicitement : une requête répétée ne peut pas inverser le pointage.
  app.post('/hr/clock', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.clock');
    const b = z.object({ employeeId: z.number().int().positive(), action: z.enum(['in', 'out']), pin: z.string().max(6).nullish() }).parse(req.body);
    if (!can(req.user, 'hr.manage')) await checkPin(b.employeeId, b.pin ?? '');
    await withTransaction(pool, async (c) => {
      const e = await lockEmployee(c, b.employeeId);
      if (!e.active) throw new ApiError('VALIDATION', `${e.name} ne fait plus partie de l’équipe active.`);
      const { rows: [open] } = await c.query(
        `SELECT id, clock_in <= now() - ${STALE} AS stale FROM time_entries WHERE employee_id = $1 AND clock_out IS NULL AND NOT forgotten`,
        [e.id],
      );
      if (b.action === 'out') {
        if (!open) throw new ApiError('CONFLICT', `${e.name} n’a pas pointé son arrivée.`);
        if (open.stale) throw new ApiError('CONFLICT', 'Départ oublié la dernière fois : pointez votre arrivée, le responsable corrigera l’ancien pointage.');
        await c.query('UPDATE time_entries SET clock_out = now() WHERE id = $1', [open.id]);
        return;
      }
      if (open && !open.stale) throw new ApiError('CONFLICT', `${e.name} a déjà pointé son arrivée.`);
      if (open) await c.query('UPDATE time_entries SET forgotten = true WHERE id = $1', [open.id]);
      const { rows: [{ day }] } = await c.query(
        `INSERT INTO time_entries (employee_id, clock_in, user_id) VALUES ($1, now(), $2) RETURNING to_char((clock_in AT TIME ZONE 'Africa/Tunis')::date, 'YYYY-MM-DD') AS day`,
        [e.id, req.user.id]);
      await markPresent(c, req.user, e.id, day, 'Arrivée pointée : présent');
    });
    return { employees: await board() };
  });

  // ---------- Employés ----------
  const loadEmployee = async (db: Pool | PoolClient, id: number) =>
    rowToEmployee((await db.query(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [id])).rows[0]);

  /** Nom de la fiche : celui du compte choisi, sinon celui saisi. */
  const nameFor = async (c: PoolClient, name: string, userId: number | null | undefined) => {
    if (!userId) return name;
    const { rows: [u] } = await c.query('SELECT display_name FROM users WHERE id = $1 FOR SHARE', [userId]);
    if (!u) throw new ApiError('VALIDATION', 'Ce compte n’existe plus : rechargez l’écran.');
    return u.display_name as string;
  };
  const accountTaken = (e: unknown) => (isUniqueViolation(e, 'employees_user_key') ? new ApiError('CONFLICT', 'Ce compte a déjà une fiche employé.') : e);

  // Comptes à proposer dans la fiche employé (nom et identifiant seulement) : accessible au responsable du personnel.
  app.get('/hr/accounts', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, u.username, u.role, e.id AS employee_id FROM users u LEFT JOIN employees e ON e.user_id = u.id
       WHERE u.active OR e.id IS NOT NULL ORDER BY u.role = 'admin', u.display_name`,
    );
    return { accounts: rows.map((r): HrAccount => ({ id: r.id, displayName: r.display_name, username: r.username, role: r.role, employeeId: r.employee_id })) };
  });

  app.get('/hr/employees', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { rows } = await pool.query(`${EMPLOYEE_SELECT} ORDER BY e.active DESC, e.name`);
    return { employees: rows.map(rowToEmployee) };
  });

  app.post('/hr/employees', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'hr.manage');
    const b = employeeBody.parse(req.body);
    const pinHash = b.pin ? await hashPassword(b.pin) : null;
    const employee = await withTransaction(pool, async (c) => {
      const { rows: [r] } = await c.query(
        `INSERT INTO employees (name, position, phone, hired_on, pay_type, pay_rate_millimes, active, note, pin_hash, user_id)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [await nameFor(c, b.name, b.userId), b.position, b.phone, b.hiredOn, b.payType, b.payRate, b.active, b.note, pinHash, b.userId ?? null],
      );
      return loadEmployee(c, r.id);
    }).catch((e) => { throw accountTaken(e); });
    return reply.status(201).send({ employee });
  });

  app.put('/hr/employees/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { id } = idParam.parse(req.params);
    const b = employeeBody.parse(req.body);
    const pinHash = b.pin ? await hashPassword(b.pin) : null;
    const employee = await withTransaction(pool, async (c) => {
      const e = await lockEmployee(c, id);
      const userId: number | null = b.userId === undefined ? e.user_id : b.userId;
      if (e.active && !b.active) {
        const { rows: [open] } = await c.query('SELECT 1 FROM time_entries WHERE employee_id = $1 AND clock_out IS NULL AND NOT forgotten', [id]);
        if (open) throw new ApiError('CONFLICT', `${e.name} a un pointage en cours : pointez son départ d’abord.`);
      }
      await c.query(
        `UPDATE employees SET name = $1, position = $2, phone = $3, hired_on = $4::date, pay_type = $5, pay_rate_millimes = $6,
           active = $7, note = $8, pin_hash = CASE WHEN $9::boolean THEN $10 ELSE pin_hash END, user_id = $12 WHERE id = $11`,
        [await nameFor(c, b.name, userId), b.position, b.phone, b.hiredOn, b.payType, b.payRate, b.active, b.note, b.pin !== undefined, pinHash, id, userId],
      );
      return loadEmployee(c, id);
    }).catch((err) => { throw accountTaken(err); });
    if (b.pin !== undefined) attempts.delete(id);
    return { employee };
  });

  app.delete('/hr/employees/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { id } = idParam.parse(req.params);
    return withTransaction(pool, async (c) => {
      const e = await lockEmployee(c, id);
      const { rows: [{ used }] } = await c.query(
        `SELECT EXISTS (SELECT 1 FROM time_entries WHERE employee_id = $1) OR EXISTS (SELECT 1 FROM leaves WHERE employee_id = $1)
             OR EXISTS (SELECT 1 FROM pay_operations WHERE employee_id = $1) OR EXISTS (SELECT 1 FROM attendance_days WHERE employee_id = $1)
             OR EXISTS (SELECT 1 FROM hr_corrections WHERE employee_id = $1) OR EXISTS (SELECT 1 FROM salary_payments WHERE employee_id = $1) AS used`, [id]);
      if (used) throw new ApiError('CONFLICT', `${e.name} a déjà des pointages, des congés ou des opérations de paie : décochez « Dans l’équipe » au lieu de supprimer la fiche.`);
      await c.query('DELETE FROM employees WHERE id = $1', [id]);
      return { ok: true };
    });
  });

  // ---------- Pointages : consultation et corrections ----------
  app.get('/hr/entries', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const q = z.object({ month }).parse(req.query);
    const sched = await scheduleOf(pool);
    const { rows } = await pool.query(
      `${entrySelect(await scheduleOf(pool))} WHERE t.clock_in >= ($1::date)::timestamp AT TIME ZONE 'Africa/Tunis'
         AND t.clock_in < ($1::date + interval '1 month') AT TIME ZONE 'Africa/Tunis'
       ORDER BY t.clock_in DESC LIMIT 2000`,
      [`${q.month}-01`],
    );
    return { entries: rows.map(rowToEntry) };
  });

  const saveEntry = async (user: FastifyRequest['user'], b: z.infer<typeof entryBody>, id: number | null) => {
    const userId = user.id;
    const from = Date.parse(b.clockIn);
    const to = b.clockOut === null ? null : Date.parse(b.clockOut);
    if (Math.max(from, to ?? 0) > Date.now() + 60_000) throw new ApiError('VALIDATION', 'Un pointage ne peut pas être dans le futur.');
    if (to !== null && to <= from) throw new ApiError('VALIDATION', 'Le départ doit être après l’arrivée.');
    if (to !== null && to - from > 24 * 3600_000) throw new ApiError('VALIDATION', 'Un pointage ne peut pas dépasser 24 heures.');
    try {
      return await withTransaction(pool, async (c) => {
        await lockEmployee(c, b.employeeId);
        const { rows: [clash] } = await c.query(
          `SELECT 1 FROM time_entries WHERE employee_id = $1 AND id <> $2 AND NOT forgotten
             AND clock_in < coalesce($4::timestamptz, 'infinity') AND coalesce(clock_out, 'infinity') > $3::timestamptz LIMIT 1`,
          [b.employeeId, id ?? 0, b.clockIn, b.clockOut],
        );
        if (clash) throw new ApiError('CONFLICT', 'Ce pointage chevauche un autre pointage de la même personne.');
        const before = id === null ? null : (await c.query('SELECT * FROM time_entries WHERE id = $1 AND employee_id = $2', [id, b.employeeId])).rows[0];
        if (id !== null && !before) throw new ApiError('NOT_FOUND', 'Pointage introuvable.');
        const { rows: [r] } = id === null
          ? await c.query(
            `INSERT INTO time_entries (employee_id, clock_in, clock_out, note, user_id, corrected) VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
            [b.employeeId, b.clockIn, b.clockOut, b.note, userId])
          : await c.query(
            `UPDATE time_entries SET clock_in = $2, clock_out = $3, note = $4, user_id = $5, corrected = true, forgotten = false
             WHERE id = $6 AND employee_id = $1 RETURNING *`,
            [b.employeeId, b.clockIn, b.clockOut, b.note, userId, id]);
        if (!r) throw new ApiError('NOT_FOUND', 'Pointage introuvable.');
        await logEntryChange(c, user, b.employeeId, before ?? null, r, b.note);
        const { rows: [{ day }] } = await c.query(`SELECT to_char(($1::timestamptz AT TIME ZONE 'Africa/Tunis')::date, 'YYYY-MM-DD') AS day`, [r.clock_in]);
        await markPresent(c, user, b.employeeId, day, b.note ?? 'Pointage ajouté : présent');
        return rowToEntry((await c.query(`${entrySelect(await scheduleOf(c))} WHERE t.id = $1`, [r.id])).rows[0]);
      });
    } catch (e) {
      if (isUniqueViolation(e, 'time_entries_single_open')) throw new ApiError('CONFLICT', 'Cette personne a déjà un pointage en cours.');
      throw e;
    }
  };

  app.post('/hr/entries', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'hr.manage');
    return reply.status(201).send({ entry: await saveEntry(req.user, entryBody.parse(req.body), null) });
  });

  app.put('/hr/entries/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    return { entry: await saveEntry(req.user, entryBody.parse(req.body), idParam.parse(req.params).id) };
  });

  app.delete('/hr/entries/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: text(200) }).parse(req.query);
    return withTransaction(pool, async (c) => {
      const { rows: [r] } = await c.query('DELETE FROM time_entries WHERE id = $1 RETURNING *', [id]);
      if (!r) throw new ApiError('NOT_FOUND', 'Pointage introuvable.');
      await logEntryChange(c, req.user, r.employee_id, r, null, reason);
      return { ok: true };
    });
  });

  // ---------- Congés et absences ----------
  app.get('/hr/leaves', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const { rows } = await pool.query(`${LEAVE_SELECT} ORDER BY l.from_day DESC, l.id DESC LIMIT 500`);
    return { leaves: rows.map(rowToLeave) };
  });

  app.post('/hr/leaves', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'hr.manage');
    const b = leaveBody.parse(req.body);
    if (b.toDay < b.fromDay) throw new ApiError('VALIDATION', 'La date de fin doit suivre la date de début.');
    if (Date.parse(b.toDay) - Date.parse(b.fromDay) > 366 * 86_400_000) throw new ApiError('VALIDATION', 'Période limitée à un an.');
    const leave = await withTransaction(pool, async (c) => {
      await lockEmployee(c, b.employeeId);
      const { rows: [clash] } = await c.query(
        'SELECT 1 FROM leaves WHERE employee_id = $1 AND from_day <= $3::date AND to_day >= $2::date LIMIT 1', [b.employeeId, b.fromDay, b.toDay]);
      if (clash) throw new ApiError('CONFLICT', 'Un congé ou une absence existe déjà sur ces dates.');
      const { rows: [r] } = await c.query(
        'INSERT INTO leaves (employee_id, kind, from_day, to_day, note, user_id) VALUES ($1, $2, $3::date, $4::date, $5, $6) RETURNING id',
        [b.employeeId, b.kind, b.fromDay, b.toDay, b.note, req.user.id]);
      // La fiche de paie suit la période : une autre qualification de ces jours (absent, malade, repos…) cède la place.
      await c.query(
        `DELETE FROM attendance_days WHERE employee_id = $1 AND day BETWEEN $2::date AND $3::date AND status NOT IN ('travaillee', $4)`,
        [b.employeeId, b.fromDay, b.toDay, b.kind]);
      return rowToLeave((await c.query(`${LEAVE_SELECT} WHERE l.id = $1`, [r.id])).rows[0]);
    });
    return reply.status(201).send({ leave });
  });

  app.delete('/hr/leaves/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    return withTransaction(pool, async (c) => {
      const { rows: [l] } = await c.query('DELETE FROM leaves WHERE id = $1 RETURNING employee_id, kind, to_char(from_day, \'YYYY-MM-DD\') AS f, to_char(to_day, \'YYYY-MM-DD\') AS t', [idParam.parse(req.params).id]);
      if (!l) throw new ApiError('NOT_FOUND', 'Congé introuvable.');
      // Les jours marqués ainsi depuis la fiche de paie redeviennent des jours normaux.
      await c.query('DELETE FROM attendance_days WHERE employee_id = $1 AND day BETWEEN $2::date AND $3::date AND status = $4', [l.employee_id, l.f, l.t, l.kind]);
      return { ok: true };
    });
  });

  // ---------- Récapitulatif du mois ----------
  app.get('/hr/month', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'hr.manage');
    const q = z.object({ month }).parse(req.query);
    const sched = await scheduleOf(pool);
    const { rows } = await pool.query(
      `WITH m AS (SELECT $1::date AS d1, ($1::date + interval '1 month')::date AS d2),
            t AS (SELECT t.*, (t.clock_in AT TIME ZONE 'Africa/Tunis')::date AS day FROM time_entries t),
            w AS (SELECT t.employee_id, count(DISTINCT t.day) FILTER (WHERE t.clock_out IS NOT NULL)::int AS days,
                         coalesce(sum(${workedSql('t.clock_in', 't.clock_out', sched)}), 0)::int AS minutes,
                         count(*) FILTER (WHERE t.clock_out IS NULL AND (t.forgotten OR t.clock_in <= now() - ${STALE}))::int AS to_fix
                  FROM t, m WHERE t.day >= m.d1 AND t.day < m.d2 GROUP BY t.employee_id),
            l AS (SELECT l.employee_id, l.kind, sum(least(l.to_day, m.d2 - 1) - greatest(l.from_day, m.d1) + 1)::int AS days
                  FROM leaves l, m WHERE l.from_day < m.d2 AND l.to_day >= m.d1 GROUP BY l.employee_id, l.kind)
       SELECT e.id, e.name, e.position, e.pay_type, e.pay_rate_millimes,
              coalesce(w.days, 0) AS days, coalesce(w.minutes, 0) AS minutes, coalesce(w.to_fix, 0) AS to_fix,
              (SELECT json_object_agg(l.kind, l.days) FROM l WHERE l.employee_id = e.id) AS leaves
       FROM employees e LEFT JOIN w ON w.employee_id = e.id
       WHERE e.active OR w.employee_id IS NOT NULL OR EXISTS (SELECT 1 FROM l WHERE l.employee_id = e.id)
       ORDER BY e.name`,
      [`${q.month}-01`],
    );
    return {
      rows: rows.map((r): MonthRow => ({
        employeeId: r.id, name: r.name, position: r.position, daysWorked: r.days, minutes: r.minutes, toFix: r.to_fix,
        leaveDays: { conge: 0, maladie: 0, absence: 0, ...(r.leaves ?? {}) }, payType: r.pay_type, payRate: r.pay_rate_millimes,
        estimate: r.pay_rate_millimes === null ? null : r.pay_type === 'mois' ? r.pay_rate_millimes : Math.round((r.minutes * r.pay_rate_millimes) / 60),
      })),
    };
  });
}
