import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HrCorrection, PayOperation, PaySummary, PlanWeek } from '@jarmonie/shared';
import { api, setup, TEST_URL, type TestCtx } from './helpers.js';

/** Novembre 2026 : le 2 est un lundi. */
const MONTH = '2026-11';
const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}`;
/** Arrivée à 08:00 (Tunis) et `hours` heures de travail ; au-delà de 5 h, la pause 13 h → 14 h est sautée (non comptée). */
const span = (d: string, hours: number) => ({
  clockIn: `${d}T08:00:00+01:00`,
  clockOut: new Date(Date.parse(`${d}T08:00:00+01:00`) + (hours > 5 ? hours + 1 : hours) * 3600_000).toISOString(),
});

describe.skipIf(!TEST_URL)('Paie : planning, heures supplémentaires, primes et avances', () => {
  let ctx: TestCtx;
  let employeeId: number;
  let managerToken: string;
  beforeAll(async () => {
    ctx = await setup();
    const a = api(ctx, 'admin');
    employeeId = (await a.post('/hr/employees', { name: 'Sami Trabelsi', payType: 'mois', payRate: 1_200_000 })).json().employee.id;
    // Responsable du personnel sans être administrateur.
    await a.post('/users', { username: 'rh1', displayName: 'Responsable RH', role: 'caissier', password: 'secret12', permissions: ['hr.manage'] });
    managerToken = (await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'rh1', password: 'secret12' } })).json().token;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  const as = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    ctx.app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  const summary = async () => (await api(ctx, 'admin').get(`/hr/pay/employees/${employeeId}?month=${MONTH}`)).json() as { summary: PaySummary; operations: PayOperation[] };
  const plan = async () => (await api(ctx, 'admin').get(`/hr/plan?employeeId=${employeeId}&month=${MONTH}`)).json() as { weeks: PlanWeek[]; corrections: HrCorrection[] };
  const planDay = async (d: string) => (await plan()).weeks.flatMap((w) => w.days).find((x) => x.day === d)!;
  const fixDay = (body: object) => api(ctx, 'admin').put('/hr/days', { employeeId, ...body });

  it('paie réservée à l’administrateur, contrôlée par le serveur ; jamais accordable', async () => {
    for (const [m, url, body] of [
      ['GET', '/hr/pay?month=2026-11'], ['GET', `/hr/pay/employees/${employeeId}?month=2026-11`], ['GET', '/hr/pay/settings'],
      ['PUT', '/hr/pay/settings', {}], ['POST', '/hr/pay/operations', { employeeId, kind: 'prime', amount: 1000, day: day(10), period: MONTH, reason: 'x' }],
      ['POST', '/hr/pay/operations/1/cancel', { reason: 'x' }],
    ] as const) {
      expect((await as(managerToken, m, url, body)).statusCode, url).toBe(403);
      expect((await as(ctx.tokens.caissier, m, url, body)).statusCode, url).toBe(403);
    }
    // Le planning et les corrections restent ouverts au responsable du personnel.
    expect((await as(managerToken, 'GET', `/hr/plan?employeeId=${employeeId}&month=${MONTH}`)).statusCode).toBe(200);
    expect((await as(ctx.tokens.caissier, 'GET', `/hr/plan?employeeId=${employeeId}&month=${MONTH}`)).statusCode).toBe(403);
    const r = await api(ctx, 'admin').post('/users', { username: 'paie1', displayName: 'X', role: 'caissier', password: 'secret12', permissions: ['pay.manage'] });
    expect(r.statusCode).toBe(400);
  });

  it('paramètres : formule par défaut, coefficient des heures supplémentaires à configurer', async () => {
    const a = api(ctx, 'admin');
    expect((await a.get('/hr/pay/settings')).json().settings).toEqual({
      schedule: { start: '08:00', breakStart: '13:00', breakEnd: '14:00', end: '17:00' },
      weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 1500, restCoef: 1500, overtimeCoef: null, deductSick: false,
    });
    expect((await a.put('/hr/pay/settings', { weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 900, overtimeCoef: null })).statusCode).toBe(400);
    // Horaires : heures par jour et seuil hebdomadaire calculés, journée en heures entières.
    const sched = (schedule: object, workDays = [1, 2, 3, 4, 5, 6]) => a.put('/hr/pay/settings', { schedule, workDays, leaveCoef: 1500, overtimeCoef: null });
    expect((await sched({ start: '08:00', breakStart: '13:00', breakEnd: '14:00', end: '16:30' })).json().error.message).toContain('nombre d’heures entier');
    expect((await sched({ start: '14:00', breakStart: '13:00', breakEnd: '14:00', end: '17:00' })).statusCode).toBe(400);
    expect((await sched({ start: '07:00', breakStart: '12:00', breakEnd: '13:00', end: '16:00' }, [1, 2, 3, 4, 5])).json().settings).toMatchObject({ hoursPerDay: 8, weeklyHours: 40 });
    expect((await sched({ start: '08:00', breakStart: '13:00', breakEnd: '14:00', end: '17:00' })).json().settings).toMatchObject({ hoursPerDay: 8, weeklyHours: 48 });
    const { summary: s } = await summary();
    expect(s).toMatchObject({ base: 1_200_000, hourlyRate: 37_500, balance: 1_200_000 });
  });

  it('48 h sans dépassement, puis 50 h : seules 2 h sont supplémentaires', async () => {
    const a = api(ctx, 'admin');
    for (let d = 2; d <= 7; d++) expect((await a.post('/hr/entries', { employeeId, ...span(day(d), 8), note: 'Saisie' })).statusCode).toBe(201);
    let s = (await summary()).summary;
    expect(s.minutes).toMatchObject({ worked: 2880, overtime: 0 });
    expect(s.lines).toEqual([]);
    // Samedi corrigé : 10 h au lieu de 8 h.
    const sat = (await planDay(day(7))).entries[0]!;
    expect((await fixDay({ day: day(7), status: null, entries: [{ id: sat.id, ...span(day(7), 10) }], reason: 'Inventaire' })).statusCode).toBe(200);
    s = (await summary()).summary;
    expect(s.minutes).toMatchObject({ worked: 3000, overtime: 120, covered: 2880, outside: 120 });
    expect(s.lines.find((l) => l.key === 'hs')).toMatchObject({ minutes: 120, amount: null });
    expect(s.pending.join(' ')).toContain('prix des heures supplémentaires n’est pas encore fixé');
    // Coefficient fixé : 2 h × 37,500 × 1,25 = 93,750, ajoutées une seule fois.
    await a.put('/hr/pay/settings', { weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 1500, overtimeCoef: 1250 });
    s = (await summary()).summary;
    expect(s.lines.find((l) => l.key === 'hs')).toMatchObject({ amount: 93_750 });
    expect(s.balance).toBe(1_200_000 + 93_750);
    const log = (await plan()).corrections.find((c) => c.day === day(7) && c.action === 'pointage_modifie')!;
    expect(log).toMatchObject({ reason: 'Inventaire', userName: 'Admin Test' });
    expect(log.after!.clockOut).toBe(span(day(7), 10).clockOut);
  });

  it('congé prévu travaillé : présent ce jour-là, le planning garde le congé, × 1,5', async () => {
    const a = api(ctx, 'admin');
    expect((await a.post('/hr/leaves', { employeeId, kind: 'conge', fromDay: day(11), toDay: day(11) })).statusCode).toBe(201);
    // Semaine du 9 : lundi, mardi, jeudi, vendredi, samedi 8 h ; mercredi 11 en congé.
    for (const d of [9, 10, 12, 13, 14]) await a.post('/hr/entries', { employeeId, ...span(day(d), 8) });
    expect((await planDay(day(11)))).toMatchObject({ planned: 'conge', presence: 'conge' });
    expect((await fixDay({ day: day(11), status: 'travaillee', entries: [span(day(11), 8)], reason: 'Rappelé pour une livraison' })).statusCode).toBe(200);
    expect(await planDay(day(11))).toMatchObject({ planned: 'conge', presence: 'travaillee', minutes: 480 });
    const s = (await summary()).summary;
    // 8 h × 37,500 × (1,5 − 1) = 150,000 : déjà couvertes par le salaire, seule la majoration s'ajoute.
    expect(s.lines.find((l) => l.key === 'conge')).toMatchObject({ minutes: 480, covered: true, amount: 150_000 });
  });

  it('chevauchement congé + au-delà de 48 h : une seule majoration, la plus élevée', async () => {
    const a = api(ctx, 'admin');
    // Semaine du 16 : 9 h du lundi au vendredi (45 h), samedi 21 en congé travaillé 5 h → 3 h de congé, 2 h de chevauchement.
    await a.post('/hr/leaves', { employeeId, kind: 'conge', fromDay: day(21), toDay: day(21) });
    for (let d = 16; d <= 20; d++) await a.post('/hr/entries', { employeeId, ...span(day(d), 9) });
    await fixDay({ day: day(21), status: 'travaillee', entries: [span(day(21), 5)], reason: 'Renfort samedi' });
    let s = (await summary()).summary;
    expect(s.lines.find((l) => l.key === 'chevauchement')).toMatchObject({ minutes: 120, coef: 1500, provisional: false, amount: 112_500 });
    // Sans coefficient HS : chevauchement signalé avant validation.
    await a.put('/hr/pay/settings', { weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 1500, overtimeCoef: null });
    s = (await summary()).summary;
    expect(s.lines.find((l) => l.key === 'chevauchement')).toMatchObject({ provisional: true });
    expect(s.pending.join(' ')).toContain('travaillées en congé et en plus');
    await a.put('/hr/pay/settings', { weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 1500, overtimeCoef: 1250 });
  });

  it('journée sans pointage : à vérifier, puis qualifiée absence avec motif et auteur ; une journée retirée', async () => {
    // Mardi 24 : aucun pointage.
    expect((await planDay(day(24))).presence).toBe('a_verifier');
    expect((await fixDay({ day: day(24), status: 'absence', entries: [span(day(24), 8)], reason: 'x' })).statusCode).toBe(400);
    expect((await fixDay({ day: day(24), status: 'absence', entries: [], reason: '' })).statusCode).toBe(400);
    expect((await as(managerToken, 'PUT', '/hr/days', { employeeId, day: day(24), status: 'absence', entries: [], reason: 'Absent sans prévenir' })).statusCode).toBe(200);
    // La journée rejoint aussi l'onglet Congés (absence d'un jour).
    expect(await planDay(day(24))).toMatchObject({ planned: 'absence', presence: 'absence', mark: { reason: 'Absent sans prévenir', userName: 'Responsable RH' } });
    const s = (await summary()).summary;
    expect(s.absenceDays).toBe(1);
    // Une journée = 1 200 ÷ 4 ÷ 6 = 50,000 TND. Les autres jours sans pointage sont avant la création de la fiche : pas retirés.
    expect(s.pending.join(' ')).toContain('1 jour d’absence retiré du salaire : − 50,000 TND');
    expect(s.deduction).toMatchObject({ dayValue: 50_000, absence: 1, unverified: 0, amount: 50_000 });
    expect(s.balance).toBe(s.base! + s.additional + s.bonuses - s.advances - 50_000);
    expect((await plan()).corrections.find((c) => c.day === day(24))).toMatchObject({ action: 'journee_qualifiee', after: { status: 'absence' }, userName: 'Responsable RH' });
    // Pointage oublié ajouté : la journée redevient travaillée et ses heures comptent.
    const worked = s.minutes.worked;
    expect((await fixDay({ day: day(24), status: null, entries: [span(day(24), 8)], reason: 'Oubli de pointage' })).statusCode).toBe(200);
    expect(await planDay(day(24))).toMatchObject({ presence: 'travaillee', minutes: 480, mark: null });
    expect((await summary()).summary.minutes.worked).toBe(worked + 480);
    expect((await fixDay({ day: day(24), status: null, entries: (await planDay(day(24))).entries.map((e) => ({ id: e.id, clockIn: e.clockIn, clockOut: e.clockOut })), reason: 'x' })).statusCode).toBe(400);
  });

  it('chevauchement de deux pointages refusé, rien n’est enregistré', async () => {
    const r = await fixDay({ day: day(25), status: null, entries: [span(day(25), 8), { clockIn: `${day(25)}T10:00:00+01:00`, clockOut: `${day(25)}T12:00:00+01:00` }], reason: 'x' });
    expect(r.statusCode).toBe(409);
    expect((await planDay(day(25))).entries).toEqual([]);
  });

  it('prime et avance : ajoutée une fois, déduite une fois, corrigée ou annulée en gardant la trace', async () => {
    const a = api(ctx, 'admin');
    const base = (await summary()).summary;
    expect((await a.post('/hr/pay/operations', { employeeId, kind: 'prime', amount: 100_000, day: day(28), period: MONTH, reason: '' })).statusCode).toBe(400);
    const prime = (await a.post('/hr/pay/operations', { employeeId, kind: 'prime', amount: 100_000, day: day(28), period: MONTH, reason: 'Objectif de ventes' })).json().operation as PayOperation;
    const avance = (await a.post('/hr/pay/operations', { employeeId, kind: 'avance', amount: 200_000, day: day(15), period: MONTH, reason: null })).json().operation as PayOperation;
    expect(prime).toMatchObject({ kind: 'prime', amount: 100_000, period: MONTH, day: day(28), reason: 'Objectif de ventes', userName: 'Admin Test' });
    let s = (await summary()).summary;
    expect(s).toMatchObject({ bonuses: 100_000, advances: 200_000, balance: base.balance! + 100_000 - 200_000 });

    // Correction de l'avance : 150 TND. L'ancienne est annulée, la nouvelle la remplace.
    expect((await a.put(`/hr/pay/operations/${avance.id}`, { amount: 150_000, day: day(15), period: MONTH, reason: null, correction: '' })).statusCode).toBe(400);
    const fixed = (await a.put(`/hr/pay/operations/${avance.id}`, { amount: 150_000, day: day(15), period: MONTH, reason: 'Remise en espèces', correction: 'Mauvais montant' })).json().operation as PayOperation;
    expect(fixed).toMatchObject({ replacesId: avance.id, amount: 150_000 });
    expect((await a.put(`/hr/pay/operations/${avance.id}`, { amount: 1, day: day(15), period: MONTH, correction: 'x' })).statusCode).toBe(409);
    s = (await summary()).summary;
    expect(s.advances).toBe(150_000);

    // Avance sur la période suivante : ne touche pas novembre.
    await a.post('/hr/pay/operations', { employeeId, kind: 'avance', amount: 50_000, day: day(30), period: '2026-12', reason: null });
    expect((await summary()).summary.advances).toBe(150_000);

    expect((await a.post(`/hr/pay/operations/${prime.id}/cancel`, { reason: 'Prime saisie par erreur' })).statusCode).toBe(200);
    expect((await a.post(`/hr/pay/operations/${prime.id}/cancel`, { reason: 'encore' })).statusCode).toBe(409);
    const { summary: after, operations } = await summary();
    expect(after).toMatchObject({ bonuses: 0, advances: 150_000, balance: base.balance! - 150_000 });
    const old = operations.find((o) => o.id === avance.id)!;
    expect(old).toMatchObject({ voidReason: 'Corrigée : Mauvais montant', voidedBy: 'Admin Test', replacedById: fixed.id });
    expect(operations.find((o) => o.id === prime.id)).toMatchObject({ voidReason: 'Prime saisie par erreur' });
    expect(operations).toHaveLength(4);
  });

  it('liste du mois : un récapitulatif par employé ; fiche avec opérations de paie non supprimable', async () => {
    const a = api(ctx, 'admin');
    const list = (await a.get(`/hr/pay?month=${MONTH}`)).json().summaries as PaySummary[];
    expect(list.find((x) => x.employeeId === employeeId)).toMatchObject({ advances: 150_000 });
    const other = (await a.post('/hr/employees', { name: 'Sans heures' })).json().employee;
    await a.post('/hr/pay/operations', { employeeId: other.id, kind: 'avance', amount: 1000, day: day(3), period: MONTH });
    expect((await a.del(`/hr/employees/${other.id}`)).statusCode).toBe(409);
  });

  it('suppression d’un pointage : tracée avec son motif', async () => {
    const a = api(ctx, 'admin');
    const e = (await planDay(day(13))).entries[0]!;
    expect((await a.del(`/hr/entries/${e.id}?reason=${encodeURIComponent('Doublon')}`)).statusCode).toBe(200);
    expect((await plan()).corrections.find((c) => c.day === day(13))).toMatchObject({ action: 'pointage_supprime', reason: 'Doublon', before: { clockIn: e.clockIn } });
  });

  it('salaire payé : un seul par mois, annulation tracée ; le caissier voit son propre salaire, sans rien modifier', async () => {
    const a = api(ctx, 'admin');
    const c = api(ctx, 'caissier');
    const pay = (body: object) => a.post('/hr/pay/salaries', { employeeId, period: MONTH, amount: 1_000_000, paidOn: '2026-11-30', method: 'especes', ...body });
    // Réservé à l'administrateur.
    expect((await c.post('/hr/pay/salaries', { employeeId, period: MONTH, amount: 1000, paidOn: '2026-11-30', method: 'especes' })).statusCode).toBe(403);
    expect((await pay({ paidOn: '2099-01-01' })).statusCode).toBe(400);
    expect((await pay({ method: 'bitcoin' })).statusCode).toBe(400);
    const first = (await pay({})).json().payment;
    expect(first).toMatchObject({ period: MONTH, amount: 1_000_000, paidOn: '2026-11-30', method: 'especes', userName: 'Admin Test', voidedAt: null });
    expect((await pay({})).statusCode).toBe(409);
    expect((await summary()).summary.paid).toMatchObject({ id: first.id });
    expect(((await a.get(`/hr/pay?month=${MONTH}`)).json().summaries as PaySummary[]).find((x) => x.employeeId === employeeId)!.paid?.id).toBe(first.id);
    expect(((await a.get(`/hr/pay?month=2026-10`)).json().summaries as PaySummary[]).find((x) => x.employeeId === employeeId)?.paid ?? null).toBeNull();
    // Annulé : reste visible avec la raison, un nouveau paiement devient possible.
    expect((await c.post(`/hr/pay/salaries/${first.id}/cancel`, { reason: 'x' })).statusCode).toBe(403);
    expect((await a.post(`/hr/pay/salaries/${first.id}/cancel`, { reason: '' })).statusCode).toBe(400);
    expect((await a.post(`/hr/pay/salaries/${first.id}/cancel`, { reason: 'Mauvais montant' })).json().payment).toMatchObject({ voidReason: 'Mauvais montant', voidedBy: 'Admin Test' });
    expect((await a.post(`/hr/pay/salaries/${first.id}/cancel`, { reason: 'encore' })).statusCode).toBe(404);
    expect((await summary()).summary.paid).toBeNull();
    const second = (await pay({ amount: 1_250_000, method: 'virement' })).json().payment;
    const sheet = (await a.get(`/hr/pay/employees/${employeeId}?month=${MONTH}`)).json() as { payments: { id: number; voidedAt: string | null }[] };
    expect(sheet.payments.map((p) => [p.id, !!p.voidedAt])).toEqual([[second.id, false], [first.id, true]]);

    // Mon salaire : compte sans fiche → rien ; compte relié → son récapitulatif seulement.
    expect((await c.get(`/hr/pay/me?month=${MONTH}`)).json()).toEqual({ employee: null });
    const { rows: [u] } = await ctx.pool.query(`SELECT id FROM users WHERE username = 'CAISSE1' OR username = 'caisse1'`);
    await ctx.pool.query('UPDATE employees SET user_id = $1 WHERE id = $2', [u.id, employeeId]);
    const me = (await c.get(`/hr/pay/me?month=${MONTH}`)).json();
    expect(me.employee).toMatchObject({ id: employeeId, name: 'Sami Trabelsi' });
    expect(me.summary).toMatchObject({ employeeId, paid: { id: second.id, amount: 1_250_000, method: 'virement' } });
    expect(me.summary.balance).toBe((await summary()).summary.balance);
    expect(me.operations.every((o: PayOperation) => !o.voidedAt)).toBe(true);
    expect(me.weeks.length).toBeGreaterThan(3);
    expect(me.payments.map((p: { id: number }) => p.id)).toEqual([second.id]);
    // Toujours pas d'accès à la paie des autres.
    expect((await c.get(`/hr/pay/employees/${employeeId}?month=${MONTH}`)).statusCode).toBe(403);
    // Fiche avec salaire payé : non supprimable.
    expect((await a.del(`/hr/employees/${employeeId}`)).statusCode).toBe(409);
  });

  it('jour marqué « Maladie » et dimanche travaillé payé × 1,5', async () => {
    expect((await fixDay({ day: day(27), status: 'maladie', entries: [], reason: 'Certificat médical' })).statusCode).toBe(200);
    expect((await planDay(day(27))).presence).toBe('maladie');
    expect((await summary()).summary.sickDays).toBeGreaterThanOrEqual(1);
    // Dimanche 29 : jour de repos, 2 h travaillées.
    expect((await fixDay({ day: day(29), status: null, entries: [span(day(29), 2)], reason: 'Inventaire' })).statusCode).toBe(200);
    const s = (await summary()).summary;
    const repos = s.lines.find((l) => l.key === 'repos' || l.key === 'repos_hs');
    expect(repos).toMatchObject({ coef: 1500 });
    expect(s.minutes.rest).toBe(120);
    // Coefficient réglable, enregistré avec les autres réglages.
    const cur = (await api(ctx, 'admin').get('/hr/pay/settings')).json().settings;
    const saved = await api(ctx, 'admin').put('/hr/pay/settings', { ...cur, restCoef: 2000 });
    expect(saved.json().settings.restCoef).toBe(2000);
    expect((await summary()).summary.lines.find((l) => l.key === 'repos' || l.key === 'repos_hs')!.coef).toBeGreaterThanOrEqual(2000);
    await api(ctx, 'admin').put('/hr/pay/settings', cur);
  });

  it('fiche de paie et onglet Congés tenus ensemble ; un pointage rend la journée présente', async () => {
    const a = api(ctx, 'admin');
    const id = (await a.post('/hr/employees', { name: 'Leila Congés', payType: 'mois', payRate: 1_200_000 })).json().employee.id as number;
    const fix = (body: object) => a.put('/hr/days', { employeeId: id, reason: 'Test', entries: [], ...body });
    const leaves = async () => ((await a.get('/hr/leaves')).json().leaves as { id: number; employeeId: number; kind: string; fromDay: string; toDay: string }[])
      .filter((l) => l.employeeId === id).map((l) => `${l.kind} ${l.fromDay.slice(8)}→${l.toDay.slice(8)}`).sort();
    const dayOf = async (d: string, month = MONTH) => ((await a.get(`/hr/plan?employeeId=${id}&month=${month}`)).json().weeks as PlanWeek[])
      .flatMap((w) => w.days).find((x) => x.day === d)!;

    // Absent depuis la fiche de paie : la journée apparaît dans l'onglet Congés ; le lendemain prolonge la même période.
    expect((await fix({ day: day(2), status: 'absence' })).statusCode).toBe(200);
    expect(await leaves()).toEqual(['absence 02→02']);
    await fix({ day: day(3), status: 'absence' });
    expect(await leaves()).toEqual(['absence 02→03']);
    // Finalement présent lundi : le jour quitte la période.
    expect((await fix({ day: day(2), status: null, entries: [span(day(2), 8)] })).statusCode).toBe(200);
    expect(await leaves()).toEqual(['absence 03→03']);

    // Congé saisi dans l'onglet Congés : visible dans la fiche de paie.
    expect((await a.post('/hr/leaves', { employeeId: id, kind: 'conge', fromDay: day(9), toDay: day(13) })).statusCode).toBe(201);
    expect(await dayOf(day(10))).toMatchObject({ planned: 'conge', presence: 'conge' });
    // Malade le mercredi : la période est coupée en deux, le mercredi devient une maladie.
    await fix({ day: day(11), status: 'maladie' });
    expect(await leaves()).toEqual(['absence 03→03', 'conge 09→10', 'conge 12→13', 'maladie 11→11']);
    expect(await dayOf(day(11))).toMatchObject({ planned: 'maladie', presence: 'maladie' });
    // Remis en congé : les deux morceaux se rejoignent.
    await fix({ day: day(11), status: 'conge' });
    expect(await leaves()).toEqual(['absence 03→03', 'conge 09→13']);
    // Samedi puis lundi : la période se prolonge par-dessus le dimanche (jour de repos).
    await fix({ day: day(14), status: 'conge' });
    await fix({ day: day(16), status: 'conge' });
    expect(await leaves()).toEqual(['absence 03→03', 'conge 09→16']);
    // Repos un jour de congé : le jour quitte la période.
    await fix({ day: day(13), status: 'repos' });
    expect(await leaves()).toEqual(['absence 03→03', 'conge 09→12', 'conge 14→16']);
    expect((await dayOf(day(13))).presence).toBe('repos');

    // Période supprimée dans l'onglet Congés : les jours marqués ainsi dans la fiche de paie redeviennent normaux.
    const all = (await a.get('/hr/leaves')).json().leaves as { id: number; employeeId: number; fromDay: string }[];
    expect((await a.del(`/hr/leaves/${all.find((l) => l.employeeId === id && l.fromDay === day(9))!.id}`)).statusCode).toBe(200);
    expect(await dayOf(day(11))).toMatchObject({ planned: 'travail', presence: 'a_verifier', mark: null });
    // Période créée sur un jour marqué Repos : la période l'emporte.
    await fix({ day: day(18), status: 'repos' });
    await a.post('/hr/leaves', { employeeId: id, kind: 'conge', fromDay: day(18), toDay: day(18) });
    expect(await dayOf(day(18))).toMatchObject({ presence: 'conge', mark: null });

    // Pointage ajouté un jour d'absence : présent, l'absence quitte l'onglet Congés.
    await fix({ day: day(19), status: 'absence' });
    expect(await leaves()).toContain('absence 19→19');
    expect((await a.post('/hr/entries', { employeeId: id, ...span(day(19), 8) })).statusCode).toBe(201);
    expect(await dayOf(day(19))).toMatchObject({ presence: 'travaillee', mark: null });
    expect(await leaves()).not.toContain('absence 19→19');

    // Arrivée pointée aujourd'hui alors que la journée était marquée absente : présent automatiquement, dès l'arrivée.
    const today = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
    expect((await fix({ day: today, status: 'absence' })).statusCode).toBe(200);
    expect((await dayOf(today, today.slice(0, 7))).presence).toBe('absence');
    expect((await a.post('/hr/clock', { employeeId: id, action: 'in' })).statusCode).toBe(200);
    expect(await dayOf(today, today.slice(0, 7))).toMatchObject({ presence: 'travaillee', mark: null, open: true });
    expect((await a.get('/hr/leaves')).json().leaves.some((l: { employeeId: number; fromDay: string }) => l.employeeId === id && l.fromDay === today)).toBe(false);
    const log = ((await a.get(`/hr/plan?employeeId=${id}&month=${today.slice(0, 7)}`)).json().corrections as HrCorrection[]).find((c) => c.day === today && c.action === 'qualification_retiree');
    expect(log).toMatchObject({ before: { status: 'absence' }, reason: 'Arrivée pointée : présent' });
    await a.post('/hr/clock', { employeeId: id, action: 'out' });
  });
});
