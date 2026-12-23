import { formatAmount as money, type Millimes } from './money.js';
import { formatMinutes as formatHours, type LeaveKind } from './hr.js';

/**
 * Paie : planning prévu, présence réelle, heures supplémentaires, majorations, primes et avances.
 * Tous les montants sont calculés en fractions exactes (BigInt) puis arrondis au millime, une fois par ligne.
 */

/** Qualification de la journée réelle, saisie par l'administrateur. */
export const DAY_STATUSES = ['travaillee', 'absence', 'conge', 'maladie', 'repos'] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];
export const DAY_STATUS_LABELS: Record<DayStatus, string> = { travaillee: 'Travaillée', absence: 'Absence', conge: 'Congé', maladie: 'Maladie', repos: 'Repos' };

/** Planning prévu : jour de travail habituel, repos, ou congé enregistré dans l'onglet Congés. */
export type PlannedStatus = 'travail' | 'repos' | LeaveKind;
export const PLANNED_LABELS: Record<PlannedStatus, string> = { travail: 'Travail', repos: 'Repos', conge: 'Congé', maladie: 'Maladie', absence: 'Absence prévue' };

/** Présence réelle affichée : qualification de l'administrateur, sinon déduite du pointage. */
export type PresenceStatus = DayStatus | 'maladie' | 'a_verifier' | 'a_venir';
export const PRESENCE_LABELS: Record<PresenceStatus, string> = { ...DAY_STATUS_LABELS, a_verifier: 'Sans pointage', a_venir: 'À venir' };

export const PAY_KINDS = ['prime', 'avance'] as const;
export type PayKind = (typeof PAY_KINDS)[number];
export const PAY_KIND_LABELS: Record<PayKind, string> = { prime: 'Prime', avance: 'Avance' };

export const WEEKDAY_LABELS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'] as const;

/** Horaires d'une journée normale, heure de Tunis « HH:MM » : la pause n'est jamais comptée comme travaillée. */
export interface WorkSchedule { start: string; breakStart: string; breakEnd: string; end: string }
export const DEFAULT_SCHEDULE: WorkSchedule = { start: '08:00', breakStart: '13:00', breakEnd: '14:00', end: '17:00' };

/** « 08:30 » → 510 */
export const hmToMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Durée de travail d'une journée normale, pause retirée (8 h → 480). */
export function scheduleMinutes(s: WorkSchedule): number {
  return hmToMinutes(s.end) - hmToMinutes(s.start) - (hmToMinutes(s.breakEnd) - hmToMinutes(s.breakStart));
}
/** Jour civil à Tunis (UTC+1 toute l'année) d'un instant ISO. */
export const tunisDayOf = (iso: string) => new Date(Date.parse(iso) + 3600_000).toISOString().slice(0, 10);

/**
 * Minutes travaillées d'un pointage terminé : la partie passée dans la pause (13 h → 14 h par défaut)
 * n'est pas comptée. Ainsi 08:00 → 17:00 sans pointer la pause donne bien 8 h.
 * La pause du jour d'arrivée et celle du lendemain (pointage de nuit) sont retirées.
 */
export function workedMinutes(clockIn: string, clockOut: string, s: WorkSchedule): { minutes: number; pause: number } {
  const a = Date.parse(clockIn);
  const b = Date.parse(clockOut);
  const d0 = tunisDayOf(clockIn);
  let pause = 0;
  for (const d of [d0, addDays(d0, 1)]) {
    const bs = Date.parse(`${d}T${s.breakStart}:00+01:00`);
    const be = Date.parse(`${d}T${s.breakEnd}:00+01:00`);
    pause += Math.max(0, Math.min(b, be) - Math.max(a, bs));
  }
  return { minutes: Math.max(0, Math.floor((b - a - pause) / 60_000)), pause: Math.round(pause / 60_000) };
}

export interface PayrollSettings {
  /** Horaires normaux : 08:00 → 13:00, pause, 14:00 → 17:00. */
  schedule: WorkSchedule;
  /** Taux horaire normal = (salaire mensuel de base / weeksPerMonth) / hoursPerDay */
  weeksPerMonth: number;
  hoursPerDay: number;
  /** Jours travaillés du planning habituel : 1 = lundi … 7 = dimanche. */
  workDays: number[];
  /** Au-delà, dans une même semaine (lundi → dimanche), les heures sont supplémentaires. */
  weeklyHours: number;
  /** Coefficients en millièmes : 1500 = × 1,5. */
  leaveCoef: number;
  /** Heures travaillées un jour de repos (jour hors planning habituel, dimanche…). */
  restCoef: number;
  /** null : pas encore fixé, le montant des heures supplémentaires reste à configurer. */
  overtimeCoef: number | null;
  /** Les jours de maladie sont aussi retirés du salaire (les absences et jours sans pointage le sont toujours). */
  deductSick: boolean;
}

export const DEFAULT_PAYROLL: PayrollSettings = { schedule: DEFAULT_SCHEDULE, weeksPerMonth: 4, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5, 6], weeklyHours: 48, leaveCoef: 1500, restCoef: 1500, overtimeCoef: null, deductSick: false };

/** 1500 → "1,5" */
export function formatCoef(c: number): string {
  return (c / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
}

/** "1,5" ou "1.5" → 1500 ; null si invalide. */
export function parseCoef(input: string): number | null {
  const m = /^\s*(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}

export interface PayEntry {
  id: number;
  /** Jour du pointage à Tunis (jour de l'arrivée), AAAA-MM-JJ. */
  day: string;
  clockIn: string;
  clockOut: string | null;
  minutes: number;
  /** Minutes de pause retirées (pointage qui couvre la pause). */
  pause?: number;
  /** Départ oublié (marqué, ou arrivée de plus de 16 h sans départ) : 0 minute tant qu'il n'est pas corrigé. */
  forgotten: boolean;
  corrected: boolean;
  note: string | null;
}

export interface PayLeave { kind: LeaveKind; fromDay: string; toDay: string }

export interface DayMark {
  day: string;
  status: DayStatus;
  reason: string;
  userName: string | null;
  updatedAt: string;
}

export interface PlanDay {
  day: string;
  /** 1 = lundi … 7 = dimanche */
  weekday: number;
  inPeriod: boolean;
  planned: PlannedStatus;
  plannedMinutes: number;
  entries: PayEntry[];
  /** Minutes des pointages terminés. */
  minutes: number;
  /** Pointage en cours (pas encore compté). */
  open: boolean;
  /** Départs oubliés (non comptés). */
  toFix: number;
  mark: DayMark | null;
  presence: PresenceStatus;
  /** Minutes de ce jour au-delà du seuil hebdomadaire. */
  overtimeMinutes: number;
  /** Arrivée après l'heure normale d'un jour de travail prévu (information seulement). */
  lateMinutes: number;
}

export interface PlanWeek { monday: string; days: PlanDay[]; minutes: number; overtimeMinutes: number }

// ---------- Dates (jours civils AAAA-MM-JJ, sans fuseau) ----------
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fromDate = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(d: string, n: number): string {
  const x = toDate(d);
  x.setUTCDate(x.getUTCDate() + n);
  return fromDate(x);
}
/** 1 = lundi … 7 = dimanche */
export function weekday(d: string): number {
  return toDate(d).getUTCDay() || 7;
}
export const mondayOf = (d: string) => addDays(d, 1 - weekday(d));
/** 'AAAA-MM' → premier et dernier jour. */
export function periodBounds(period: string): { first: string; last: string } {
  const first = `${period}-01`;
  const next = toDate(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { first, last: addDays(fromDate(next), -1) };
}
/** Semaines entières (lundi → dimanche) qui touchent la période : les heures supplémentaires se comptent par semaine. */
export function planRange(period: string): { from: string; to: string } {
  const { first, last } = periodBounds(period);
  return { from: mondayOf(first), to: addDays(mondayOf(last), 6) };
}

/**
 * Planning prévu et présence réelle, semaine par semaine.
 * Un congé ne porte que sur les jours habituellement travaillés : un dimanche au milieu d'un congé reste un repos.
 * Les minutes de chaque semaine sont prises dans l'ordre des arrivées : au-delà du seuil, elles sont supplémentaires.
 */
export function buildPlan(o: {
  settings: PayrollSettings; period: string; today: string;
  entries: PayEntry[]; leaves: PayLeave[]; marks: DayMark[];
}): PlanWeek[] {
  const { settings: s } = o;
  const { first, last } = periodBounds(o.period);
  const { from, to } = planRange(o.period);
  const limit = s.weeklyHours * 60;
  const weeks: PlanWeek[] = [];
  for (let monday = from; monday <= to; monday = addDays(monday, 7)) {
    const days: PlanDay[] = [];
    for (let i = 0; i < 7; i++) {
      const day = addDays(monday, i);
      const wd = i + 1;
      const working = s.workDays.includes(wd);
      const leave = working ? o.leaves.find((l) => l.fromDay <= day && day <= l.toDay) : undefined;
      const planned: PlannedStatus = leave ? leave.kind : working ? 'travail' : 'repos';
      // Minutes recalculées sur les horaires : la pause n'est jamais comptée.
      const entries = o.entries.filter((e) => e.day === day).sort((a, b) => a.clockIn.localeCompare(b.clockIn))
        .map((e) => (e.clockOut ? { ...e, ...workedMinutes(e.clockIn, e.clockOut, s.schedule) } : e));
      const closed = entries.filter((e) => e.clockOut && !e.forgotten);
      const minutes = closed.reduce((t, e) => t + e.minutes, 0);
      const open = entries.some((e) => !e.clockOut && !e.forgotten);
      const toFix = entries.filter((e) => !e.clockOut && e.forgotten).length;
      const mark = o.marks.find((m) => m.day === day) ?? null;
      // Un pointage (terminé, en cours ou à corriger) prouve la présence, quelle que soit la qualification enregistrée.
      const presence: PresenceStatus = minutes > 0 || open || toFix ? 'travaillee'
        : mark ? mark.status
          : day >= o.today ? 'a_venir'
            : planned === 'travail' ? 'a_verifier'
              : planned === 'maladie' ? 'maladie' : planned === 'absence' ? 'absence' : planned;
      const firstIn = entries[0] ? hmToMinutes(new Date(Date.parse(entries[0].clockIn) + 3600_000).toISOString().slice(11, 16)) : null;
      const lateMinutes = planned === 'travail' && firstIn !== null ? Math.max(0, firstIn - hmToMinutes(s.schedule.start)) : 0;
      days.push({
        day, weekday: wd, inPeriod: day >= first && day <= last, planned, plannedMinutes: planned === 'travail' ? s.hoursPerDay * 60 : 0,
        entries, minutes, open, toFix, mark, presence, overtimeMinutes: 0, lateMinutes,
      });
    }
    // Ordre chronologique des pointages de la semaine : seules les minutes au-delà du seuil sont supplémentaires.
    let total = 0;
    const closed = days.flatMap((d) => d.entries.filter((e) => e.clockOut && !e.forgotten).map((e) => ({ d, e }))).sort((a, b) => a.e.clockIn.localeCompare(b.e.clockIn));
    for (const { d, e } of closed) {
      const normal = Math.max(0, Math.min(e.minutes, limit - total));
      d.overtimeMinutes += e.minutes - normal;
      total += e.minutes;
    }
    weeks.push({ monday, days, minutes: total, overtimeMinutes: days.reduce((t, d) => t + d.overtimeMinutes, 0) });
  }
  return weeks;
}

export interface PayOperation {
  id: number;
  employeeId: number;
  kind: PayKind;
  amount: Millimes;
  /** Date de l'opération (remise de l'avance, attribution de la prime). */
  day: string;
  /** Période de paie concernée, AAAA-MM. */
  period: string;
  reason: string | null;
  userName: string | null;
  createdAt: string;
  /** Opération corrigée par celle-ci. */
  replacesId: number | null;
  /** Annulée ou remplacée par une correction : ne compte plus. */
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
  /** Correction qui la remplace. */
  replacedById: number | null;
}

/** Salaire d'un mois marqué comme payé. */
export const SALARY_METHODS = ['especes', 'virement', 'cheque'] as const;
export type SalaryMethod = (typeof SALARY_METHODS)[number];
export const SALARY_METHOD_LABELS: Record<SalaryMethod, string> = { especes: 'Espèces', virement: 'Virement', cheque: 'Chèque' };
export interface SalaryPayment {
  id: number;
  employeeId: number;
  /** AAAA-MM */
  period: string;
  amount: Millimes;
  /** AAAA-MM-JJ */
  paidOn: string;
  method: SalaryMethod;
  note: string | null;
  userName: string | null;
  createdAt: string;
  /** Annulé : ne compte plus, reste visible. */
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
}

/** Trace d'une correction de pointage ou de journée. */
export interface HrCorrection {
  id: number;
  employeeId: number;
  day: string;
  action: 'pointage_ajoute' | 'pointage_modifie' | 'pointage_supprime' | 'journee_qualifiee' | 'qualification_retiree';
  before: { clockIn?: string | null; clockOut?: string | null; status?: DayStatus } | null;
  after: { clockIn?: string | null; clockOut?: string | null; status?: DayStatus } | null;
  reason: string | null;
  userName: string | null;
  createdAt: string;
}
export const CORRECTION_LABELS: Record<HrCorrection['action'], string> = {
  pointage_ajoute: 'Pointage ajouté', pointage_modifie: 'Heures modifiées', pointage_supprime: 'Pointage retiré',
  journee_qualifiee: 'État du jour changé', qualification_retiree: 'État du jour retiré',
};

export type PayLineKey = 'conge' | 'repos' | 'hs' | 'chevauchement' | 'repos_hs';

export interface PayLine {
  key: PayLineKey;
  label: string;
  minutes: number;
  /** Coefficient appliqué (millièmes) ; null : à configurer. */
  coef: number | null;
  /** true : heure déjà payée dans le salaire de base, seule la différence de majoration est ajoutée. */
  covered: boolean;
  /** null : montant en attente d'un coefficient. */
  amount: Millimes | null;
  /** Montant calculé provisoirement : règle à confirmer avant validation. */
  provisional: boolean;
  detail: string;
}

export interface PaySummary {
  employeeId: number;
  name: string;
  position: string | null;
  period: string;
  payType: 'heure' | 'mois';
  payRate: Millimes | null;
  /** Au mois : salaire mensuel de base. À l'heure : heures travaillées × taux. */
  base: Millimes | null;
  /** Taux horaire normal, arrondi au millime pour l'affichage. */
  hourlyRate: Millimes | null;
  hourlyRateRounded: boolean;
  minutes: {
    worked: number;
    /** Travaillées pendant un congé prévu (chevauchement compris). */
    leave: number;
    /** Au-delà du seuil hebdomadaire (chevauchement compris). */
    overtime: number;
    /** À la fois pendant un congé et au-delà du seuil. */
    overlap: number;
    /** Travaillées un jour de repos (chevauchement compris). */
    rest: number;
    /** À la fois un jour de repos et au-delà du seuil. */
    restOverlap: number;
    /** Déjà payées par le salaire de base. */
    covered: number;
    /** Travaillées hors du planning normal. */
    outside: number;
    planned: number;
  };
  lines: PayLine[];
  additional: Millimes;
  bonuses: Millimes;
  advances: Millimes;
  /** Jours de travail prévus non travaillés, retirés du salaire (au mois seulement). */
  deduction: {
    /** Valeur d'une journée = salaire ÷ semaines par mois ÷ jours de travail par semaine. null : à l'heure ou salaire inconnu. */
    dayValue: Millimes | null;
    absence: number;
    /** Jours sans pointage ni qualification, retirés automatiquement. */
    unverified: number;
    sick: number;
    amount: Millimes;
  };
  /** null : salaire de base inconnu. */
  balance: Millimes | null;
  /** Calculs en attente ou à vérifier avant validation. */
  pending: string[];
  /** Salaire du mois déjà payé (paiement en vigueur) ; null : pas encore payé. Ajouté par le serveur. */
  paid?: SalaryPayment | null;
  absenceDays: number;
  sickDays: number;
  leaveDays: number;
  unverifiedDays: number;
  toFix: number;
}

/** Arrondi au millime le plus proche (moitié vers le haut) d'une fraction positive ou nulle. */
function round(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

/** plural(2, 'journée prévue', 'journées prévues') → « 2 journées prévues » */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

/** Récapitulatif de paie d'un employé pour une période. */
export function summarizePay(o: {
  settings: PayrollSettings; period: string;
  employee: { id: number; name: string; position: string | null; payType: 'heure' | 'mois'; payRate: Millimes | null };
  weeks: PlanWeek[]; operations: PayOperation[];
  /** Premier jour d'emploi (embauche, sinon création de la fiche) : un jour sans pointage avant n'est pas retiré. */
  startDay?: string | null;
}): PaySummary {
  const { settings: s, employee: e } = o;
  const days = o.weeks.flatMap((w) => w.days).filter((d) => d.inPeriod);
  let worked = 0, leave = 0, overtime = 0, overlap = 0, rest = 0, restOverlap = 0;
  for (const d of days) {
    worked += d.minutes;
    overtime += d.overtimeMinutes;
    if (d.planned === 'conge') { leave += d.minutes; overlap += d.overtimeMinutes; }
    if (d.planned === 'repos') { rest += d.minutes; restOverlap += d.overtimeMinutes; }
  }
  const leaveOnly = leave - overlap;
  const restOnly = rest - restOverlap;
  const otOnly = overtime - overlap - restOverlap;
  const monthly = e.payType === 'mois';
  const rate = e.payRate;
  // Taux horaire = numérateur / dénominateur, en millimes par heure.
  const rateDen = BigInt(monthly ? s.weeksPerMonth * s.hoursPerDay : 1);
  const rateNum = rate === null ? null : BigInt(rate);
  /** Valeur de `minutes` au coefficient `coef` ; covered : seule la différence avec l'heure déjà payée. */
  const value = (minutes: number, coef: number, covered: boolean) =>
    rateNum === null ? null : round(rateNum * BigInt(minutes) * BigInt(covered ? coef - 1000 : coef), rateDen * 60n * 1000n);
  // Au mois, le salaire couvre le planning (congés payés compris) ; au-delà du seuil, l'heure est hors planning.
  // À l'heure, toute heure travaillée est déjà payée dans le salaire de base.
  const otCovered = !monthly;
  const lines: PayLine[] = [];
  const pending: string[] = [];
  const coefText = (c: number) => `× ${formatCoef(c)}`;

  if (leaveOnly > 0) {
    lines.push({
      key: 'conge', label: 'Travail pendant un congé prévu', minutes: leaveOnly, coef: s.leaveCoef, covered: true,
      amount: value(leaveOnly, s.leaveCoef, true), provisional: false,
      detail: `${formatHours(leaveOnly)} ${coefText(s.leaveCoef)} : heures déjà couvertes par le salaire de base, seule la majoration (${coefText(s.leaveCoef)} − 1) est ajoutée`,
    });
  }
  if (restOnly > 0) {
    lines.push({
      key: 'repos', label: 'Travail un jour de repos', minutes: restOnly, coef: s.restCoef, covered: true,
      amount: value(restOnly, s.restCoef, true), provisional: false,
      detail: `${formatHours(restOnly)} ${coefText(s.restCoef)} : heures comprises dans les ${s.weeklyHours} h de la semaine, seule la majoration (${coefText(s.restCoef)} − 1) est ajoutée`,
    });
  }
  if (otOnly > 0) {
    const c = s.overtimeCoef;
    lines.push({
      key: 'hs', label: `Heures supplémentaires (au-delà de ${s.weeklyHours} h par semaine)`, minutes: otOnly, coef: c, covered: otCovered,
      amount: c === null ? null : value(otOnly, c, otCovered), provisional: false,
      detail: c === null ? `${formatHours(otOnly)} : montant à configurer (coefficient des heures supplémentaires non fixé)`
        : `${formatHours(otOnly)} ${coefText(c)}${otCovered ? ' : seule la majoration est ajoutée' : ' : heures hors planning, payées en entier'}`,
    });
    if (c === null) pending.push(`${formatHours(otOnly)} de travail en plus des ${s.weeklyHours} h : le prix des heures supplémentaires n’est pas encore fixé (bouton Réglages).`);
  }
  if (overlap > 0) {
    const c = s.overtimeCoef === null ? s.leaveCoef : Math.max(s.leaveCoef, s.overtimeCoef);
    const provisional = s.overtimeCoef === null;
    lines.push({
      key: 'chevauchement', label: 'Congé travaillé au-delà du seuil hebdomadaire', minutes: overlap, coef: c, covered: otCovered,
      amount: value(overlap, c, otCovered), provisional,
      detail: provisional
        ? `${formatHours(overlap)} ${coefText(c)} provisoirement (coefficient congé) : coefficient des heures supplémentaires manquant, à confirmer`
        : `${formatHours(overlap)} ${coefText(c)} : une seule majoration, la plus élevée des deux`,
    });
    if (provisional) pending.push(`${formatHours(overlap)} travaillées en congé et en plus des ${s.weeklyHours} h : comptées ${coefText(c)} en attendant le prix des heures supplémentaires.`);
  }
  if (restOverlap > 0) {
    const c = s.overtimeCoef === null ? s.restCoef : Math.max(s.restCoef, s.overtimeCoef);
    const provisional = s.overtimeCoef === null;
    lines.push({
      key: 'repos_hs', label: 'Jour de repos travaillé au-delà du seuil hebdomadaire', minutes: restOverlap, coef: c, covered: otCovered,
      amount: value(restOverlap, c, otCovered), provisional,
      detail: provisional
        ? `${formatHours(restOverlap)} ${coefText(c)} provisoirement (coefficient jour de repos) : coefficient des heures supplémentaires manquant, à confirmer`
        : `${formatHours(restOverlap)} ${coefText(c)} : une seule majoration, la plus élevée des deux`,
    });
    if (provisional) pending.push(`${formatHours(restOverlap)} travaillées un jour de repos et en plus des ${s.weeklyHours} h : comptées ${coefText(c)} en attendant le prix des heures supplémentaires.`);
  }

  const base = rate === null ? null : monthly ? rate : round(BigInt(rate) * BigInt(worked), 60n);
  const additional = lines.reduce((t, l) => t + (l.amount ?? 0), 0);
  const live = o.operations.filter((x) => !x.voidedAt && x.period === o.period && x.employeeId === e.id);
  const bonuses = live.filter((x) => x.kind === 'prime').reduce((t, x) => t + x.amount, 0);
  const advances = live.filter((x) => x.kind === 'avance').reduce((t, x) => t + x.amount, 0);

  const absenceDays = days.filter((d) => d.presence === 'absence').length;
  const sickDays = days.filter((d) => d.presence === 'maladie').length;
  const leaveDays = days.filter((d) => d.presence === 'conge').length;
  const unverifiedDays = days.filter((d) => d.presence === 'a_verifier').length;

  // Jours de travail non travaillés : une journée = salaire ÷ semaines ÷ jours de travail. Congé et repos ne retirent rien.
  const perMonth = BigInt(s.weeksPerMonth * s.workDays.length);
  const dayValue = monthly && rateNum !== null ? round(rateNum, perMonth) : null;
  const started = (d: PlanDay) => !o.startDay || d.day >= o.startDay;
  /** Jour où il devait travailler : ni repos ni congé payé prévu. */
  const due = (d: PlanDay) => d.planned !== 'repos' && d.planned !== 'conge';
  const cut = {
    absence: days.filter((d) => d.presence === 'absence' && due(d)).length,
    unverified: days.filter((d) => d.presence === 'a_verifier' && started(d)).length,
    sick: s.deductSick ? days.filter((d) => d.presence === 'maladie' && due(d)).length : 0,
  };
  const cutDays = cut.absence + cut.unverified + cut.sick;
  const cutAmount = monthly && rateNum !== null ? Math.min(Number(rateNum), round(rateNum * BigInt(cutDays), perMonth)) : 0;
  const toFix = days.reduce((t, d) => t + d.toFix, 0);
  const emptyWorked = days.filter((d) => d.mark?.status === 'travaillee' && d.minutes === 0).length;
  if (rate === null) pending.unshift(monthly ? 'Salaire pas encore saisi : ajoutez-le dans l’onglet Équipe.' : 'Prix de l’heure pas encore saisi : ajoutez-le dans l’onglet Équipe.');
  const minus = (n: number) => (dayValue === null ? '' : ` : − ${money(dayValue * n)} TND`);
  if (sickDays) pending.push(cut.sick ? `${plural(cut.sick, 'jour')} de maladie retiré${cut.sick > 1 ? 's' : ''} du salaire${minus(cut.sick)}.` : `${plural(sickDays, 'jour')} de maladie : rien n’est retiré du salaire (voir Réglages).`);
  if (cut.absence) pending.push(monthly ? `${plural(cut.absence, 'jour')} d’absence retiré${cut.absence > 1 ? 's' : ''} du salaire${minus(cut.absence)}.` : `${plural(cut.absence, 'jour')} d’absence.`);
  if (cut.unverified) pending.push(`${plural(cut.unverified, 'jour')} sans pointage retiré${cut.unverified > 1 ? 's' : ''} du salaire${minus(cut.unverified)}. S’il était là, touchez « Modifier » → Présent.`);
  else if (unverifiedDays) pending.push(`${plural(unverifiedDays, 'jour')} sans pointage : touchez « Modifier » et dites s’il était présent, absent ou en congé.`);
  if (toFix) pending.push(`${plural(toFix, 'départ non pointé', 'départs non pointés')} : indiquez l’heure de départ, sinon ces heures ne comptent pas.`);
  if (emptyWorked) pending.push(`${plural(emptyWorked, 'jour')} « présent » sans heures : indiquez l’arrivée et le départ.`);
  if (days.some((d) => d.open)) pending.push('Pointage en cours : ses heures seront comptées au départ.');

  const hourly = rate === null ? null : { num: BigInt(rate), den: rateDen };
  return {
    employeeId: e.id, name: e.name, position: e.position, period: o.period, payType: e.payType, payRate: rate, base,
    hourlyRate: hourly && round(hourly.num, hourly.den), hourlyRateRounded: !!hourly && hourly.num % hourly.den !== 0n,
    minutes: {
      worked, leave, overtime, overlap, rest, restOverlap,
      covered: monthly ? worked - overtime : worked,
      outside: monthly ? overtime : 0,
      planned: days.reduce((t, d) => t + d.plannedMinutes, 0),
    },
    lines, additional, bonuses, advances,
    deduction: { dayValue, ...cut, amount: cutAmount },
    balance: base === null ? null : base + additional + bonuses - advances - cutAmount,
    pending, absenceDays, sickDays, leaveDays, unverifiedDays, toFix,
  };
}
