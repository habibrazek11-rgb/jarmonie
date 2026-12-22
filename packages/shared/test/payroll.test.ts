import { describe, expect, it } from 'vitest';
import {
  addDays, buildPlan, DEFAULT_PAYROLL, scheduleMinutes, workedMinutes, mondayOf, parseCoef, formatCoef, planRange, summarizePay, weekday,
  type DayMark, type PayEntry, type PayLeave, type PayOperation, type PayrollSettings,
} from '../src/index.js';

/** Novembre 2026 : le 2 est un lundi. */
const PERIOD = '2026-11';
const MON = '2026-11-02';
const day = (i: number) => addDays(MON, i);
const SALARY = 1_200_000; // 1 200 TND → taux horaire (1 200 / 4) / 8 = 37,500 TND

let nextId = 1;
/** Pointage de `hours` heures (et `extra` minutes) de travail à partir de 08:00 à Tunis (07:00 UTC), pause 13 h → 14 h sautée. */
const work = (d: string, hours: number, extra = 0): PayEntry => {
  const minutes = hours * 60 + extra;
  const clockIn = `${d}T07:00:00.000Z`;
  const span = minutes > 300 ? minutes + 60 : minutes;
  return { id: nextId++, day: d, clockIn, clockOut: new Date(Date.parse(clockIn) + span * 60_000).toISOString(), minutes, forgotten: false, corrected: false, note: null };
};
/** Pointage entre deux heures de Tunis, « HH:MM ». */
const at = (d: string, from: string, to: string): PayEntry =>
  ({ id: nextId++, day: d, clockIn: `${d}T${from}:00+01:00`, clockOut: `${d}T${to}:00+01:00`, minutes: 0, forgotten: false, corrected: false, note: null });
const sixDays = (hours: number[]) => hours.map((h, i) => work(day(i), h));

function pay(o: { period?: string; entries: PayEntry[]; leaves?: PayLeave[]; marks?: DayMark[]; ops?: PayOperation[]; settings?: Partial<PayrollSettings>; payType?: 'heure' | 'mois'; rate?: number | null }) {
  const settings = { ...DEFAULT_PAYROLL, ...o.settings };
  const period = o.period ?? PERIOD;
  const weeks = buildPlan({ settings, period, today: '2099-01-01', entries: o.entries, leaves: o.leaves ?? [], marks: o.marks ?? [] });
  return {
    weeks,
    s: summarizePay({
      settings, period, weeks, operations: o.ops ?? [],
      employee: { id: 1, name: 'Sami', position: null, payType: o.payType ?? 'mois', payRate: o.rate === undefined ? SALARY : o.rate },
    }),
  };
}
const line = (s: ReturnType<typeof pay>['s'], key: string) => s.lines.find((l) => l.key === key);

describe('dates', () => {
  it('semaines du lundi au dimanche, plage de la période en semaines entières', () => {
    expect(weekday(MON)).toBe(1);
    expect(weekday('2026-11-01')).toBe(7);
    expect(mondayOf('2026-11-08')).toBe(MON);
    expect(planRange(PERIOD)).toEqual({ from: '2026-10-26', to: '2026-12-06' });
  });
  it('coefficients saisis en décimal, stockés en millièmes', () => {
    expect(parseCoef('1,5')).toBe(1500);
    expect(parseCoef('1.25')).toBe(1250);
    expect(parseCoef('2')).toBe(2000);
    expect(parseCoef('abc')).toBeNull();
    expect(formatCoef(1500)).toBe('1,5');
  });
});

describe('horaires 08:00 → 13:00, pause, 14:00 → 17:00', () => {
  const S = DEFAULT_PAYROLL.schedule;
  it('journée normale = 8 h, semaine = 48 h', () => {
    expect(scheduleMinutes(S)).toBe(480);
    expect(DEFAULT_PAYROLL.hoursPerDay * DEFAULT_PAYROLL.workDays.length).toBe(DEFAULT_PAYROLL.weeklyHours);
  });
  it('08:00 → 17:00 sans pointer la pause : 8 h, la pause est retirée', () => {
    expect(workedMinutes(`${MON}T08:00:00+01:00`, `${MON}T17:00:00+01:00`, S)).toEqual({ minutes: 480, pause: 60 });
  });
  it('pause pointée (08:00 → 13:00 puis 14:00 → 17:00) : rien de retiré, 8 h', () => {
    const { weeks } = pay({ entries: [at(MON, '08:00', '13:00'), at(MON, '14:00', '17:00')] });
    expect(weeks[1]!.days[0]).toMatchObject({ minutes: 480, lateMinutes: 0 });
  });
  it('travail pendant la pause non compté : 08:00 → 13:30 = 5 h', () => {
    expect(workedMinutes(`${MON}T08:00:00+01:00`, `${MON}T13:30:00+01:00`, S).minutes).toBe(300);
  });
  it('matin seul ou après-midi seul', () => {
    expect(workedMinutes(`${MON}T08:00:00+01:00`, `${MON}T12:00:00+01:00`, S).minutes).toBe(240);
    expect(workedMinutes(`${MON}T14:00:00+01:00`, `${MON}T17:00:00+01:00`, S).minutes).toBe(180);
  });
  it('arrivée 08:30 → 17:00 : 7 h 30 et 30 min de retard', () => {
    const { weeks } = pay({ entries: [at(MON, '08:30', '17:00')] });
    expect(weeks[1]!.days[0]).toMatchObject({ minutes: 450, lateMinutes: 30 });
  });
  it('six journées 08:00 → 17:00 = 48 h, aucune heure supplémentaire', () => {
    const { s } = pay({ entries: [0, 1, 2, 3, 4, 5].map((i) => at(day(i), '08:00', '17:00')) });
    expect(s.minutes).toMatchObject({ worked: 2880, overtime: 0 });
  });
  it('samedi jusqu’à 19:00 : 50 h, 2 h supplémentaires', () => {
    const { s } = pay({ entries: [...[0, 1, 2, 3, 4].map((i) => at(day(i), '08:00', '17:00')), at(day(5), '08:00', '19:00')] });
    expect(s.minutes).toMatchObject({ worked: 3000, overtime: 120 });
  });
});

describe('heures et majorations', () => {
  it('taux horaire normal = (salaire / 4) / 8', () => {
    const { s } = pay({ entries: [] });
    expect(s.hourlyRate).toBe(37_500);
    expect(s.hourlyRateRounded).toBe(false);
  });

  it('48 h sans dépassement : aucune heure supplémentaire, solde = salaire de base', () => {
    const { s, weeks } = pay({ entries: sixDays([8, 8, 8, 8, 8, 8]) });
    expect(weeks.find((w) => w.monday === MON)!.minutes).toBe(48 * 60);
    expect(s.minutes).toMatchObject({ worked: 2880, overtime: 0, covered: 2880, outside: 0 });
    expect(s.lines).toEqual([]);
    expect(s.balance).toBe(SALARY);
  });

  it('50 h : 2 h supplémentaires seulement, montant à configurer tant que le coefficient manque', () => {
    const { s, weeks } = pay({ entries: sixDays([8, 8, 8, 8, 8, 10]) });
    expect(weeks.find((w) => w.monday === MON)!.days[5]!.overtimeMinutes).toBe(120);
    expect(s.minutes).toMatchObject({ worked: 3000, overtime: 120, covered: 2880, outside: 120 });
    expect(line(s, 'hs')).toMatchObject({ minutes: 120, amount: null, coef: null });
    expect(s.pending.join(' ')).toContain('prix des heures supplémentaires n’est pas encore fixé');
    expect(s.balance).toBe(SALARY);
  });

  it('50 h avec coefficient × 1,25 : heures hors planning payées en entier, une seule fois', () => {
    const { s } = pay({ entries: sixDays([8, 8, 8, 8, 8, 10]), settings: { overtimeCoef: 1250 } });
    // 2 h × 37,500 × 1,25 = 93,750
    expect(line(s, 'hs')).toMatchObject({ amount: 93_750, covered: false });
    expect(s.balance).toBe(SALARY + 93_750);
  });

  it('heures supplémentaires classées à la minute, dans l’ordre des arrivées', () => {
    const { s } = pay({ entries: [...sixDays([8, 8, 8, 8, 8, 8]), work(day(6), 0, 37)], settings: { overtimeCoef: 1250 } });
    expect(s.minutes.overtime).toBe(37);
    // 37 min × 37 500 / 60 × 1,25 = 28 906,25 → 28 906
    expect(line(s, 'hs')!.amount).toBe(28_906);
  });

  it('congé prévu travaillé : × 1,5, heures déjà couvertes donc seule la majoration est ajoutée', () => {
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(2), toDay: day(2) }];
    const { s, weeks } = pay({ entries: sixDays([8, 8, 8, 8, 8, 8]), leaves });
    const wed = weeks.find((w) => w.monday === MON)!.days[2]!;
    // Planning et présence restent distincts : congé prévu, journée travaillée.
    expect(wed).toMatchObject({ planned: 'conge', presence: 'travaillee', minutes: 480 });
    expect(s.minutes).toMatchObject({ leave: 480, overtime: 0, overlap: 0 });
    // 8 h × 37,500 × (1,5 − 1) = 150,000 : l'heure vaut 1,5 au total, jamais 2,5.
    expect(line(s, 'conge')).toMatchObject({ minutes: 480, coef: 1500, covered: true, amount: 150_000 });
    expect(s.balance).toBe(SALARY + 150_000);
  });

  it('un congé ne couvre pas le dimanche : travailler ce jour-là n’est pas un congé travaillé', () => {
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(0), toDay: day(6) }];
    const { weeks, s } = pay({ entries: [work(day(6), 4)], leaves });
    expect(weeks.find((w) => w.monday === MON)!.days[6]!.planned).toBe('repos');
    expect(s.minutes.leave).toBe(0);
  });

  it('chevauchement congé + au-delà de 48 h, coefficient HS manquant : signalé, compté provisoirement × 1,5', () => {
    // Lundi → vendredi 9 h (45 h), samedi en congé travaillé 5 h : 3 h de congé normales, 2 h au-delà de 48 h.
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(5), toDay: day(5) }];
    const { s } = pay({ entries: sixDays([9, 9, 9, 9, 9, 5]), leaves });
    expect(s.minutes).toMatchObject({ worked: 50 * 60, leave: 300, overtime: 120, overlap: 120 });
    expect(line(s, 'conge')).toMatchObject({ minutes: 180, amount: 56_250 }); // 3 h × 37,5 × 0,5
    expect(line(s, 'chevauchement')).toMatchObject({ minutes: 120, coef: 1500, provisional: true, amount: 112_500 }); // 2 h × 37,5 × 1,5
    expect(line(s, 'hs')).toBeUndefined();
    expect(s.pending.join(' ')).toContain('travaillées en congé et en plus');
  });

  it('chevauchement : une seule majoration, la plus élevée des deux coefficients', () => {
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(5), toDay: day(5) }];
    const higherOt = pay({ entries: sixDays([9, 9, 9, 9, 9, 5]), leaves, settings: { overtimeCoef: 2000 } }).s;
    expect(line(higherOt, 'chevauchement')).toMatchObject({ coef: 2000, provisional: false, amount: 150_000 });
    const lowerOt = pay({ entries: sixDays([9, 9, 9, 9, 9, 5]), leaves, settings: { overtimeCoef: 1250 } }).s;
    expect(line(lowerOt, 'chevauchement')).toMatchObject({ coef: 1500, amount: 112_500 });
    expect(lowerOt.pending.join(' ')).not.toContain('travaillées en congé et en plus');
    // Total : jamais deux majorations pour la même heure.
    expect(lowerOt.additional).toBe(56_250 + 112_500);
  });

  it('semaine à cheval sur deux mois : le seuil de 48 h compte toute la semaine, chaque heure dans son mois', () => {
    // Semaine du lundi 30 novembre : 12 h le lundi (novembre), 9 h du mardi 1er au vendredi 4 décembre, 4 h le samedi 5.
    const mon = '2026-11-30';
    const entries = [work(mon, 12), ...[1, 2, 3, 4].map((i) => work(addDays(mon, i), 9)), work(addDays(mon, 5), 4)];
    const nov = pay({ entries, settings: { overtimeCoef: 1250 } }).s;
    expect(nov.minutes).toMatchObject({ worked: 720, overtime: 0 });
    const dec = pay({ period: '2026-12', entries, settings: { overtimeCoef: 1250 } }).s;
    // 12 + 36 = 48 h atteintes vendredi : les 4 h du samedi sont supplémentaires, comptées en décembre seulement.
    expect(dec.minutes).toMatchObject({ worked: 40 * 60, overtime: 240 });
  });

  it('journée sans pointage : à vérifier ; qualifiée absence par l’administrateur, retenue laissée en attente', () => {
    const entries = sixDays([8, 8, 8, 8, 8]);
    const before = pay({ entries }).s;
    expect(before.unverifiedDays).toBeGreaterThanOrEqual(1);
    expect(before.pending.join(' ')).toMatch(/\d+ jours sans pointage/);
    const marks: DayMark[] = [{ day: day(5), status: 'absence', reason: 'Absent sans prévenir', userName: 'Admin', updatedAt: '2026-11-08T10:00:00Z' }];
    const { s, weeks } = pay({ entries, marks });
    expect(weeks.find((w) => w.monday === MON)!.days[5]).toMatchObject({ planned: 'travail', presence: 'absence' });
    expect(s.unverifiedDays).toBe(before.unverifiedDays - 1);
    expect(s.absenceDays).toBe(1);
    expect(s.pending.join(' ')).toContain('rien n’est retiré du salaire');
    expect(s.balance).toBe(SALARY);
  });

  it('pointage oublié : heures non comptées, à corriger', () => {
    const forgotten = { ...work(day(0), 8), clockOut: null, minutes: 0, forgotten: true };
    const { s } = pay({ entries: [forgotten] });
    expect(s.toFix).toBe(1);
    expect(s.minutes.worked).toBe(0);
  });
});

describe('primes et avances', () => {
  const op = (o: Partial<PayOperation>): PayOperation => ({
    id: nextId++, employeeId: 1, kind: 'prime', amount: 0, day: '2026-11-10', period: PERIOD, reason: 'x', userName: 'Admin', createdAt: '2026-11-10T10:00:00Z',
    replacesId: null, voidedAt: null, voidedBy: null, voidReason: null, replacedById: null, ...o,
  });

  it('la prime augmente le solde, l’avance le réduit une seule fois ; annulée ou autre période : ignorée', () => {
    const ops = [
      op({ kind: 'prime', amount: 100_000 }),
      op({ kind: 'avance', amount: 200_000 }),
      op({ kind: 'avance', amount: 50_000, voidedAt: '2026-11-11T10:00:00Z', voidReason: 'Erreur' }),
      op({ kind: 'avance', amount: 70_000, period: '2026-12' }),
      op({ kind: 'prime', amount: 30_000, employeeId: 2 }),
    ];
    const { s } = pay({ entries: sixDays([8, 8, 8, 8, 8, 8]), ops });
    expect(s).toMatchObject({ bonuses: 100_000, advances: 200_000, balance: SALARY + 100_000 - 200_000 });
  });

  it('solde = salaire de base + rémunérations additionnelles + primes − avances', () => {
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(2), toDay: day(2) }];
    const ops = [op({ kind: 'prime', amount: 25_500 }), op({ kind: 'avance', amount: 300_000 })];
    const { s } = pay({ entries: sixDays([8, 8, 8, 8, 8, 8]), leaves, ops });
    expect(s.balance).toBe(SALARY + 150_000 + 25_500 - 300_000);
  });
});

describe('cas particuliers', () => {
  it('payé à l’heure : toutes les heures sont dans la base, majoration seule pour les heures supplémentaires', () => {
    const { s } = pay({ entries: sixDays([8, 8, 8, 8, 8, 10]), payType: 'heure', rate: 5_000, settings: { overtimeCoef: 1250 } });
    expect(s.base).toBe(250_000); // 50 h × 5 TND
    expect(line(s, 'hs')).toMatchObject({ covered: true, amount: 2_500 }); // 2 h × 5 × 0,25
    expect(s.minutes.covered).toBe(3000);
  });

  it('montants exacts : taux non entier arrondi pour l’affichage seulement', () => {
    const leaves: PayLeave[] = [{ kind: 'conge', fromDay: day(0), toDay: day(0) }];
    const { s } = pay({ entries: [work(day(0), 8)], leaves, rate: 950_000 });
    expect(s.hourlyRate).toBe(29_688); // 29,6875
    expect(s.hourlyRateRounded).toBe(true);
    // 8 h × 29,6875 × 0,5 = 118,750 exactement
    expect(line(s, 'conge')!.amount).toBe(118_750);
  });

  it('salaire non renseigné : solde en attente, heures toujours affichées', () => {
    const { s } = pay({ entries: sixDays([8, 8, 8, 8, 8, 10]), rate: null });
    expect(s.balance).toBeNull();
    expect(s.minutes.overtime).toBe(120);
    expect(s.pending[0]).toContain('pas encore saisi');
  });
});
