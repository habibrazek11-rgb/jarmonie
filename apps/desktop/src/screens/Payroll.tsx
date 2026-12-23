import { useCallback, useEffect, useState } from 'react';
import {
  CORRECTION_LABELS, formatAmount, formatCoef, formatMinutes, PAY_KIND_LABELS, parseCoef, SALARY_METHOD_LABELS, SALARY_METHODS, scheduleMinutes, WEEKDAY_LABELS,
  type DayStatus, type Employee, type HrCorrection, type Millimes, type PayKind, type PayLine, type PayOperation, type PayrollSettings, type PaySummary, type PlanDay,
  type PlanWeek, type PresenceStatus, type SalaryMethod, type SalaryPayment, type WorkSchedule,
} from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { MoneyInput } from '../components/MoneyInput';
import { DownloadButton } from '../components/DownloadButton';
import { RefreshButton } from '../components/RefreshButton';
import { payrollDoc, paySheetDoc } from '../lib/exports';
import { call, errorMessage } from '../lib/api';
import { dateOnly, fromField, initials, longDay, monthLabel, shiftMonth, stamp, time, todayStr, toField, useSave } from '../lib/hr';

/**
 * Paie et présence, pensées pour être simples : une seule page par employé.
 * En haut, ce qu'il faut payer ; puis ses jours (Présent, Absent, Congé, Repos) ; puis ses primes et avances.
 */

/** Mots simples pour l'état de la journée. */
const PRESENCE: Record<PresenceStatus, { label: string; tone: string }> = {
  travaillee: { label: 'Présent', tone: 'ok' }, absence: { label: 'Absent', tone: 'out' }, conge: { label: 'Congé', tone: 'info' },
  repos: { label: 'Repos', tone: 'neutral' }, maladie: { label: 'Malade', tone: 'low' }, a_verifier: { label: 'Pas de pointage', tone: 'low' },
  a_venir: { label: 'À venir', tone: 'neutral' },
};
const DAY_LABEL: Record<DayStatus, string> = { travaillee: 'Présent', absence: 'Absent', conge: 'Congé', maladie: 'Malade', repos: 'Repos' };
const tnd = (m: Millimes | null) => (m === null ? '—' : `${formatAmount(m)} TND`);
const hours = (m: number) => formatMinutes(m).replace(' h 00', ' h');
const scheduleText = (s: WorkSchedule) => `${s.start} → ${s.breakStart}, pause, ${s.breakEnd} → ${s.end}`;

function MonthNav({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="row month-nav">
      <button className="btn btn-icon" aria-label="Mois précédent" onClick={() => onChange(shiftMonth(month, -1))}><Icon name="arrowLeft" size={18} /></button>
      <strong>{monthLabel(month)}</strong>
      <button className="btn btn-icon" aria-label="Mois suivant" disabled={month >= todayStr().slice(0, 7)} onClick={() => onChange(shiftMonth(month, 1))}><Icon name="arrowRight" size={18} /></button>
    </div>
  );
}

/** Choix rapide d'un motif, avec « Autre » pour l'écrire soi-même. */
function ReasonPicker({ options, value, onChange, label = 'Pourquoi ?' }: { options: string[]; value: string; onChange: (v: string) => void; label?: string }) {
  const [other, setOther] = useState(!!value && !options.includes(value));
  return (
    <div className="field"><span>{label}</span>
      <div className="chips">
        {options.map((o) => <button key={o} type="button" className="chip" aria-pressed={!other && value === o} onClick={() => { setOther(false); onChange(o); }}>{o}</button>)}
        <button type="button" className="chip" aria-pressed={other} onClick={() => { setOther(true); onChange(''); }}>Autre…</button>
      </div>
      {other && <input className="input" name="reason" value={value} maxLength={200} placeholder="Écrivez le motif" onChange={(e) => onChange(e.target.value)} autoFocus />}
    </div>
  );
}

/** Onglet « Paie » : ce qu'il faut payer à chaque employé ce mois-ci (administrateur), ou accès aux jours de travail (responsable du personnel). */
export function PayTab({ month, employees, onOpen }: { month: string; employees: Employee[]; onOpen: (id: number) => void }) {
  const s = useSession();
  const toast = useToast();
  const admin = s.can('pay.manage');
  const [data, setData] = useState<{ settings: PayrollSettings; summaries: PaySummary[] } | null>(null);
  const [failed, setFailed] = useState('');
  const [editSettings, setEditSettings] = useState(false);
  const load = useCallback(async () => {
    if (!admin) return true;
    try {
      setData(await call<{ settings: PayrollSettings; summaries: PaySummary[] }>('GET', `/hr/pay?month=${month}`));
      setFailed('');
      return true;
    } catch (e) {
      setFailed(errorMessage(e));
      return false;
    }
  }, [admin, month]);
  useEffect(() => { void load(); }, [load]);

  if (!admin) {
    return (
      <>
        <p className="pay-help"><Icon name="info" size={18} />Touchez un employé pour voir ses jours de travail et corriger un pointage.</p>
        <div className="pay-people">
          {employees.filter((e) => e.active).map((e) => (
            <button key={e.id} className="card pay-person" onClick={() => onOpen(e.id)}>
              <span className="avatar">{initials(e.name)}</span>
              <span className="pay-person-name">{e.name}<small>{e.position ?? ' '}</small></span>
              <span className="btn btn-sm"><Icon name="clock" size={16} />Ses jours</span>
            </button>
          ))}
        </div>
      </>
    );
  }
  const rows = data?.summaries ?? [];
  return (
    <>
      <div className="toolbar">
        <p className="pay-help" style={{ margin: 0 }}><Icon name="info" size={18} />Touchez un employé pour voir ses jours, ajouter une prime ou donner une avance.</p>
        <div className="row push-right">
          <DownloadButton disabled={!data} build={() => payrollDoc({ monthLabel: monthLabel(month), settings: data!.settings, summaries: rows })} />
          <button className="btn" onClick={() => setEditSettings(true)} disabled={!data}><Icon name="parametres" size={18} />Réglages</button>
        </div>
      </div>
      {!data && (failed
        ? <div className="empty"><Icon name="alert" size={32} /><strong>La paie n’a pas pu être chargée</strong><span>{failed}</span><button className="btn" onClick={() => void load()}><Icon name="refresh" size={16} />Réessayer</button></div>
        : <div className="empty"><div className="spinner" />Chargement…</div>)}
      {data && (
        <div className="pay-people">
          {rows.map((r) => (
            <button key={r.employeeId} className="card pay-person" onClick={() => onOpen(r.employeeId)} aria-label={`Fiche de ${r.name}`}>
              <span className="avatar">{initials(r.name)}</span>
              <span className="pay-person-name">{r.name}<small>{hours(r.minutes.worked)} travaillées</small></span>
              <span className="pay-person-amount">
                <small>À payer</small>
                <strong className="num">{r.balance === null ? '—' : `${formatAmount(r.balance)} TND`}</strong>
              </span>
              <span className="pay-person-state">
                {r.paid
                  ? <span className="badge ok pay-paid"><Icon name="check" size={12} />Payé le {dateOnly(r.paid.paidOn)}</span>
                  : <span className="badge neutral">Pas encore payé</span>}
                {!r.paid && (r.pending.length
                  ? <span className="badge low"><Icon name="alert" size={12} />{r.pending.length} à vérifier</span>
                  : <span className="badge ok">Prêt à payer</span>)}
              </span>
            </button>
          ))}
          {!rows.length && <div className="empty">Aucun employé. Ajoutez-en dans l’onglet Équipe.</div>}
        </div>
      )}
      {rows.length > 0 && (
        <div className="card card-pad pay-totals">
          <span>Déjà payé <strong className="num">{formatAmount(rows.reduce((t, r) => t + (r.paid?.amount ?? 0), 0))} TND</strong></span>
          <span>Reste à payer pour {monthLabel(month)} <strong className="num pay-big">{formatAmount(rows.filter((r) => !r.paid).reduce((t, r) => t + (r.balance ?? 0), 0))} TND</strong></span>
        </div>
      )}
      {editSettings && data && <PaySettingsForm settings={data.settings} onClose={() => setEditSettings(false)} onSaved={() => { setEditSettings(false); toast('success', 'Réglages enregistrés.'); void load(); }} />}
    </>
  );
}

type SheetDialog = { kind: 'op'; opKind: PayKind; op: PayOperation | null } | { kind: 'cancel'; op: PayOperation } | { kind: 'day'; day: PlanDay } | { kind: 'settings' }
  | { kind: 'salary' } | { kind: 'unpay'; payment: SalaryPayment };
type Plan = {
  employee: { id: number; name: string; position: string | null; active: boolean };
  settings: Pick<PayrollSettings, 'schedule' | 'weeklyHours' | 'hoursPerDay' | 'workDays'>;
  weeks: PlanWeek[]; corrections: HrCorrection[];
};

/** Page d'un employé : à payer, ses jours, ses primes et avances. */
export function EmployeeSheet({ employeeId, month, onMonth, onBack, onChanged }: {
  employeeId: number; month: string; onMonth: (m: string) => void; onBack: () => void; onChanged: () => void;
}) {
  const s = useSession();
  const toast = useToast();
  const admin = s.can('pay.manage');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pay, setPay] = useState<{ settings: PayrollSettings; summary: PaySummary; operations: PayOperation[]; payments: SalaryPayment[] } | null>(null);
  const [failed, setFailed] = useState('');
  const [dialog, setDialog] = useState<SheetDialog | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, q] = await Promise.all([
        call<Plan>('GET', `/hr/plan?employeeId=${employeeId}&month=${month}`),
        admin ? call<NonNullable<typeof pay>>('GET', `/hr/pay/employees/${employeeId}?month=${month}`) : Promise.resolve(null),
      ]);
      setPlan(p);
      setPay(q);
      setFailed('');
      return true;
    } catch (e) {
      setFailed(errorMessage(e));
      toast('error', errorMessage(e));
      return false;
    }
  }, [employeeId, month, admin, toast]);
  useEffect(() => { void load(); }, [load]);
  const saved = (text: string) => { toast('success', text); setDialog(null); void load(); onChanged(); };

  const sum = pay?.summary;
  const ops = (pay?.operations ?? []).filter((o) => o.period === month);
  const first = plan?.employee.name.split(' ')[0] ?? '';

  return (
    <div className="page">
      <div className="page-head">
        <div className="row" style={{ gap: 14 }}>
          <button className="btn" onClick={onBack}><Icon name="arrowLeft" size={20} />Retour</button>
          <span className="avatar" style={{ width: 52, height: 52, fontSize: '1rem' }}>{plan ? initials(plan.employee.name) : ''}</span>
          <div>
            <h1>{plan?.employee.name ?? 'Chargement…'}</h1>
            <div className="sub">
              {sum ? (sum.payType === 'mois'
                ? <>Salaire : <strong>{tnd(sum.payRate)}</strong> par mois · une heure vaut <strong>{tnd(sum.hourlyRate)}</strong></>
                : <>Payé <strong>{tnd(sum.payRate)}</strong> de l’heure</>)
                : plan ? `Horaires : ${scheduleText(plan.settings.schedule)}` : ''}
            </div>
          </div>
        </div>
        <div className="actions">
          <MonthNav month={month} onChange={onMonth} />
          {admin && <DownloadButton disabled={!pay || !plan} build={() => paySheetDoc({ monthLabel: monthLabel(month), summary: pay!.summary, settings: pay!.settings, weeks: plan!.weeks, operations: ops, corrections: plan!.corrections })} />}
          <RefreshButton onRefresh={load} done="Page à jour." />
        </div>
      </div>
      <div className="page-body stack" style={{ gap: 22 }}>
        {!plan && (failed
          ? <div className="empty"><Icon name="alert" size={32} /><strong>La page n’a pas pu être chargée</strong><span>{failed}</span><button className="btn" onClick={() => void load()}><Icon name="refresh" size={16} />Réessayer</button></div>
          : <div className="empty"><div className="spinner" />Chargement…</div>)}

        {sum && pay && (
          <div className="pay-top">
            <section className="card pay-hero">
              <div className="pay-hero-k">À payer pour {monthLabel(month)}</div>
              <div className="pay-hero-v num">{sum.balance === null ? '—' : formatAmount(sum.balance)}<small> TND</small></div>
              <dl className="pay-lines">
                <dt>Salaire {sum.payType === 'mois' ? 'du mois' : `(${hours(sum.minutes.worked)})`}</dt><dd className="num">{tnd(sum.base)}</dd>
                {sum.additional > 0 && <><dt>+ Heures supplémentaires et majorées ({hours(sum.lines.reduce((t, l) => t + l.minutes, 0))})</dt><dd className="num">{tnd(sum.additional)}</dd></>}
                <dt>+ Primes</dt><dd className="num">{tnd(sum.bonuses)}</dd>
                <dt>− Avances déjà données</dt><dd className="num">{tnd(sum.advances)}</dd>
                {sum.deduction.amount > 0 && <><dt>− Jours non travaillés ({daysText(sum)})</dt><dd className="num">{tnd(sum.deduction.amount)}</dd></>}
              </dl>
              <p className="pay-note">Avant CNSS et impôts.</p>
            </section>
            <div className="stack" style={{ gap: 12 }}>
              <button className="btn btn-primary btn-lg" onClick={() => setDialog({ kind: 'op', opKind: 'prime', op: null })}><Icon name="gift" size={22} />Ajouter une prime</button>
              <button className="btn btn-lg" onClick={() => setDialog({ kind: 'op', opKind: 'avance', op: null })}><Icon name="coins" size={22} />Donner une avance</button>
              <SalaryStatus summary={sum} month={month} onPay={() => setDialog({ kind: 'salary' })} onUnpay={(payment) => setDialog({ kind: 'unpay', payment })} />
              {sum.pending.length > 0
                ? (
                  <div className="notice warning"><Icon name="alert" />
                    <div><strong>À vérifier avant de payer</strong>
                      <ul className="pay-pending">{sum.pending.map((p) => <li key={p}>{p}</li>)}</ul>
                      {pay.settings.overtimeCoef === null && sum.minutes.overtime > 0 && <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setDialog({ kind: 'settings' })}>Ouvrir les réglages</button>}
                    </div>
                  </div>
                )
                : <div className="notice success"><Icon name="check" /><div><strong>Tout est bon</strong>Aucun jour à vérifier ce mois-ci.</div></div>}
            </div>
          </div>
        )}

        {plan && (
          <section className="stack" style={{ gap: 10 }}>
            <div className="spread">
              <h2 className="pay-h2" style={{ margin: 0 }}>Les jours de {first}</h2>
              <span className="muted">Horaires normaux : <strong>{scheduleText(plan.settings.schedule)}</strong> = {hours(scheduleMinutes(plan.settings.schedule))} par jour</span>
            </div>
            {plan.weeks.map((w) => <WeekBlock key={w.monday} week={w} weeklyHours={plan.settings.weeklyHours} onFix={(d) => setDialog({ kind: 'day', day: d })} />)}
          </section>
        )}

        {admin && pay && (
          <section className="stack" style={{ gap: 10 }}>
            <h2 className="pay-h2" style={{ margin: 0 }}>Primes et avances de {monthLabel(month)}</h2>
            {ops.length ? (
              <div className="pay-ops">
                {ops.map((o) => (
                  <div key={o.id} className={`card pay-op${o.voidedAt ? ' voided' : ''}`}>
                    <span className={`badge ${o.kind === 'prime' ? 'ok' : 'info'}`}><Icon name={o.kind === 'prime' ? 'gift' : 'coins'} size={12} />{PAY_KIND_LABELS[o.kind]}</span>
                    <strong className="num pay-op-amount">{o.kind === 'avance' ? '− ' : '+ '}{formatAmount(o.amount)} TND</strong>
                    <span className="pay-op-text">{o.reason ?? (o.kind === 'avance' ? 'Avance' : '—')}<small>le {dateOnly(o.day)} · par {o.userName ?? '—'}</small>
                      {o.voidedAt && <small className="text-warning">{o.replacedById ? 'Modifiée' : 'Supprimée'} : {o.voidReason?.replace(/^Corrigée : /, '')} ({o.voidedBy})</small>}</span>
                    {!o.voidedAt && (
                      <span className="row" style={{ gap: 6 }}>
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: 'op', opKind: o.kind, op: o })}><Icon name="edit" size={16} />Modifier</button>
                        <button className="btn btn-sm btn-danger" aria-label={`Supprimer : ${PAY_KIND_LABELS[o.kind]} de ${formatAmount(o.amount)} TND`} onClick={() => setDialog({ kind: 'cancel', op: o })}><Icon name="trash" size={16} />Supprimer</button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : <div className="card card-pad muted">Aucune prime ni avance ce mois-ci.</div>}
          </section>
        )}

        {sum && pay && <CalcDetails s={sum} settings={pay.settings} />}

        {pay && pay.payments.length > 0 && (
          <details className="card pay-details">
            <summary>Salaires déjà payés ({pay.payments.filter((p) => !p.voidedAt).length})</summary>
            <table className="table">
              <thead><tr><th>Mois</th><th className="right">Montant</th><th>Payé le</th><th>Moyen</th><th>Par</th><th>État</th></tr></thead>
              <tbody>
                {pay.payments.map((p) => (
                  <tr key={p.id} className={p.voidedAt ? 'inactive' : ''}>
                    <td style={{ textTransform: 'capitalize' }}>{monthLabel(p.period)}</td>
                    <td className="right num">{p.voidedAt ? <s>{formatAmount(p.amount)}</s> : <strong>{formatAmount(p.amount)}</strong>} TND</td>
                    <td>{dateOnly(p.paidOn)}</td>
                    <td>{SALARY_METHOD_LABELS[p.method]}{p.note && <div className="cell-sub">{p.note}</div>}</td>
                    <td className="cell-sub">{p.userName ?? '—'}</td>
                    <td>{p.voidedAt ? <><span className="badge neutral">Annulé</span><div className="cell-sub">{p.voidReason} · {p.voidedBy}</div></> : <span className="badge ok"><Icon name="check" size={12} />Payé</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}

        {plan && (
          <details className="card pay-details">
            <summary>Historique des modifications ({plan.corrections.length})</summary>
            {plan.corrections.length ? (
              <table className="table">
                <thead><tr><th>Quand</th><th>Jour</th><th>Modification</th><th>Avant</th><th>Après</th><th>Motif</th><th>Par</th></tr></thead>
                <tbody>
                  {plan.corrections.map((c) => (
                    <tr key={c.id}>
                      <td className="num">{stamp(c.createdAt)}</td>
                      <td style={{ textTransform: 'capitalize' }}>{longDay(c.day)}</td>
                      <td>{CORRECTION_LABELS[c.action]}</td>
                      <td className="cell-sub">{describe(c.before)}</td>
                      <td className="cell-sub">{describe(c.after)}</td>
                      <td className="cell-sub">{c.reason ?? '—'}</td>
                      <td className="cell-sub">{c.userName ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted" style={{ margin: 0 }}>Aucune modification pour ces semaines.</p>}
          </details>
        )}
      </div>

      {dialog?.kind === 'op' && <OperationForm employeeId={employeeId} kind={dialog.opKind} op={dialog.op} month={month} name={first} paid={sum?.paid ?? null} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'salary' && sum && <SalaryForm employeeId={employeeId} name={first} month={month} summary={sum} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'unpay' && <UnpayForm payment={dialog.payment} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'cancel' && <CancelForm op={dialog.op} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'day' && plan && <DayForm employeeId={employeeId} name={first} day={dialog.day} schedule={plan.settings.schedule} coefs={pay?.settings} dayValue={pay?.summary.deduction.dayValue} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'settings' && pay && <PaySettingsForm settings={pay.settings} onClose={() => setDialog(null)} onSaved={() => saved('Réglages enregistrés.')} />}
    </div>
  );
}

const describe = (x: HrCorrection['before']) => {
  if (!x) return '—';
  if (x.status) return DAY_LABEL[x.status];
  return `${x.clockIn ? time(x.clockIn) : '?'} → ${x.clockOut ? time(x.clockOut) : 'en cours'}`;
};

/** « 2 jours : 1 absence, 1 sans pointage » */
function daysText(s: PaySummary) {
  const d = s.deduction;
  const n = d.absence + d.unverified + d.sick;
  const parts = [d.absence && `${d.absence} absence${d.absence > 1 ? 's' : ''}`, d.unverified && `${d.unverified} sans pointage`, d.sick && `${d.sick} maladie`].filter(Boolean);
  return `${n} jour${n > 1 ? 's' : ''} : ${parts.join(', ')}`;
}

const LINE_TITLES: Record<PayLine['key'], (weekly: number) => string> = {
  conge: () => 'Travail pendant un congé',
  repos: () => 'Travail un jour de repos',
  hs: (w) => `En plus des ${w} h de la semaine`,
  chevauchement: () => 'En congé et en plus des heures de la semaine',
  repos_hs: () => 'Jour de repos et en plus des heures de la semaine',
};

/** Détail du calcul, replié par défaut : pour qui veut comprendre le montant. */
function CalcDetails({ s, settings }: { s: PaySummary; settings: PayrollSettings }) {
  const m = s.minutes;
  return (
    <details className="card pay-details">
      <summary>Comment le montant est calculé</summary>
      <dl className="pay-kv">
        {s.payType === 'mois' && <><dt>Prix d’une heure = salaire ÷ {settings.weeksPerMonth} semaines ÷ {settings.hoursPerDay} h</dt><dd className="num">{formatAmount(s.payRate ?? 0)} ÷ {settings.weeksPerMonth} ÷ {settings.hoursPerDay} = <strong>{tnd(s.hourlyRate)}</strong></dd></>}
        <dt>Heures travaillées (pause de midi non comptée)</dt><dd className="num">{hours(m.worked)}</dd>
        <dt>Heures en plus des {settings.weeklyHours} h dans une semaine</dt><dd className="num">{hours(m.overtime)}</dd>
        <dt>Heures travaillées pendant un congé</dt><dd className="num">{hours(m.leave)}</dd>
        <dt>Heures travaillées un jour de repos (payées × {formatCoef(settings.restCoef)})</dt><dd className="num">{hours(m.rest)}</dd>
        <dt>Jours de congé</dt><dd className="num">{s.leaveDays}</dd>
        <dt>Jours de maladie{settings.deductSick ? '' : ' (rien n’est retiré, voir Réglages)'}</dt><dd className="num">{s.sickDays}</dd>
        <dt>Jours d’absence</dt><dd className="num">{s.absenceDays}</dd>
        {s.deduction.dayValue !== null && <>
          <dt>Prix d’une journée = salaire ÷ {settings.weeksPerMonth} semaines ÷ {settings.workDays.length} jours</dt><dd className="num">{formatAmount(s.payRate ?? 0)} ÷ {settings.weeksPerMonth} ÷ {settings.workDays.length} = <strong>{tnd(s.deduction.dayValue)}</strong></dd>
          <dt>Jours non travaillés retirés ({daysText(s)})</dt><dd className="num"><strong>− {tnd(s.deduction.amount)}</strong></dd>
        </>}
      </dl>
      {s.lines.length > 0 && (
        <table className="table" style={{ marginTop: 12 }}>
          <thead><tr><th>Heures en plus</th><th className="right">Heures</th><th className="right">Payées</th><th className="right">Montant</th></tr></thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.key}>
                <td><div className="cell-title">{LINE_TITLES[l.key](settings.weeklyHours)}</div>
                  <div className="cell-sub">{l.covered ? 'Heure déjà dans le salaire : on ajoute seulement le supplément.' : 'Heure hors salaire : payée en entier.'}</div></td>
                <td className="right num">{hours(l.minutes)}</td>
                <td className="right num">{l.coef === null ? 'Prix à fixer' : `× ${formatCoef(l.coef)}`}</td>
                <td className="right num">{l.amount === null ? <span className="badge low">En attente</span> : <><strong>{tnd(l.amount)}</strong>{l.provisional && <div><span className="badge low">Provisoire</span></div>}</>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="field-hint">Une heure n’est jamais payée deux fois. Si une heure est à la fois en congé (ou un jour de repos) et en plus des {settings.weeklyHours} h, seul le prix le plus élevé compte.</p>
    </details>
  );
}

function WeekBlock({ week, weeklyHours, onFix }: { week: PlanWeek; weeklyHours: number; onFix?: (d: PlanDay) => void }) {
  const today = todayStr();
  return (
    <section className="card pay-week">
      <header className="spread">
        <strong>Semaine du {longDay(week.monday)}</strong>
        <span className="num">
          <strong>{hours(week.minutes)}</strong> <span className="muted">sur {weeklyHours} h</span>
          {week.overtimeMinutes > 0 && <span className="badge low" style={{ marginLeft: 8 }}>+ {hours(week.overtimeMinutes)} en plus</span>}
        </span>
      </header>
      <div className="pay-days">
        {/* Jours du mois voisin : cachés sauf s'ils ont des heures (elles comptent dans la semaine). */}
        {week.days.filter((d) => d.inPeriod || d.entries.length > 0).map((d) => {
          const p = PRESENCE[d.presence];
          const plannedLeave = d.planned === 'conge' && d.presence === 'travaillee';
          return (
            <div key={d.day} className={`pay-day${d.inPeriod ? '' : ' out'}`}>
              <span className="pay-day-name">{longDay(d.day)}{!d.inPeriod && <small className="muted"> (mois voisin)</small>}</span>
              <span className="pay-day-times num">
                {d.entries.map((e) => (
                  <span key={e.id}>{time(e.clockIn)} → {e.clockOut ? time(e.clockOut) : e.forgotten ? <span className="badge low">départ non pointé</span> : 'en cours'}</span>
                ))}
                {!d.entries.length && <span className="muted">—</span>}
              </span>
              <span className="pay-day-hours num">{d.minutes ? hours(d.minutes) : ''}</span>
              <span className="pay-day-state">
                <span className={`badge ${p.tone}`}>{d.presence === 'a_verifier' && <Icon name="alert" size={12} />}{p.label}</span>
                {plannedLeave && <small className="text-warning">pendant un congé</small>}
                {d.planned === 'repos' && d.minutes > 0 && <small className="text-warning">jour de repos travaillé</small>}
                {d.lateMinutes > 0 && d.presence === 'travaillee' && <small className="muted">retard {d.lateMinutes} min</small>}
                {d.mark && <small className="muted" title={`${d.mark.reason} · ${d.mark.userName ?? ''}`}>{d.mark.reason}</small>}
              </span>
              <span className="right">{onFix && d.day <= today && d.inPeriod && <button className="btn btn-sm" aria-label={`Modifier ${longDay(d.day)}`} onClick={() => onFix(d)}><Icon name="edit" size={16} />Modifier</button>}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type Choice = 'present' | 'absence' | 'conge' | 'maladie' | 'repos';
const CHOICES: [Choice, string, string][] = [['present', 'Présent', 'check'], ['absence', 'Absent', 'x'], ['conge', 'En congé', 'gift'], ['maladie', 'Malade', 'heart'], ['repos', 'Repos', 'clock']];
const DAY_REASONS = ['Oubli de pointage', 'Erreur d’heure', 'Absence justifiée', 'Absence non justifiée'];

/** Modifier une journée : il était présent (avec ses heures), absent, en congé ou au repos. */
function DayForm({ employeeId, name, day, schedule, coefs, dayValue, onClose, onSaved }: {
  employeeId: number; name: string; day: PlanDay; schedule: WorkSchedule; coefs?: Pick<PayrollSettings, 'leaveCoef' | 'restCoef' | 'deductSick'>; dayValue?: Millimes | null; onClose: () => void; onSaved: (t: string) => void;
}) {
  const deductSick = !!coefs?.deductSick;
  type Row = { id?: number; from: string; to: string; orig?: { clockIn: string; clockOut: string | null } };
  const hhmm = (iso: string) => toField(iso).slice(11, 16);
  const [rows, setRows] = useState<Row[]>(day.entries.map((e) => ({ id: e.id, from: hhmm(e.clockIn), to: e.clockOut ? hhmm(e.clockOut) : '', orig: { clockIn: e.clockIn, clockOut: e.clockOut } })));
  const initial: Choice | null = day.mark ? (day.mark.status === 'travaillee' ? 'present' : day.mark.status)
    : day.entries.length ? 'present' : day.planned === 'travail' ? null : day.planned;
  const [choice, setChoice] = useState<Choice | null>(initial);
  const [reason, setReason] = useState('');
  const { busy, alert, setError, run } = useSave();
  const set = (i: number, k: 'from' | 'to', v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const pick = (c: Choice) => {
    setChoice(c);
    if (c === 'present' && !rows.length) setRows([{ from: schedule.start, to: schedule.end }]);
  };
  const toIso = (from: string, to: string) => {
    const clockIn = fromField(`${day.day}T${from}`);
    if (!to) return { clockIn, clockOut: null };
    const d = to <= from ? new Date(Date.parse(`${day.day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : day.day;
    return { clockIn, clockOut: fromField(`${d}T${to}`) };
  };
  // Même règle que le serveur : la pause de midi n'est pas comptée.
  const brk = (a: number, b: number) => Math.max(0, Math.min(b, Date.parse(fromField(`${day.day}T${schedule.breakEnd}`))) - Math.max(a, Date.parse(fromField(`${day.day}T${schedule.breakStart}`))));
  const minutes = choice === 'present' ? rows.reduce((t, r) => {
    if (!r.from || !r.to) return t;
    const v = toIso(r.from, r.to);
    const a = Date.parse(v.clockIn), b = Date.parse(v.clockOut!);
    return t + Math.max(0, Math.floor((b - a - brk(a, b)) / 60_000));
  }, 0) : 0;
  const save = () => {
    if (!choice) return setError(`Choisissez : ${name} était présent, absent, en congé, malade ou au repos.`);
    if (choice === 'present' && (!rows.length || rows.some((r) => !r.from))) return setError('Indiquez l’heure d’arrivée.');
    if (!reason.trim()) return setError('Choisissez le motif de la modification.');
    void run(async () => {
      const keep = (val: string | null, old?: string | null) => (old && val && hhmm(old) === hhmm(val) ? old : val);
      const entries = choice === 'present' ? rows.map((r) => {
        const v = toIso(r.from, r.to);
        // Heure non modifiée : valeur d'origine renvoyée telle quelle, avec ses secondes.
        return { ...(r.id ? { id: r.id } : {}), clockIn: keep(v.clockIn, r.orig?.clockIn)!, clockOut: keep(v.clockOut, r.orig?.clockOut) };
      }) : [];
      const status: DayStatus | null = choice === 'present' ? null : choice;
      await call('PUT', '/hr/days', { employeeId, day: day.day, status, entries, reason: reason.trim() });
      onSaved('Journée enregistrée, le montant est mis à jour.');
    });
  };
  return (
    <Modal title={`Modifier — ${longDay(day.day)}`} onClose={onClose} locked={busy} wide
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary btn-lg" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      <div className="field"><span>Ce jour-là, {name} était :</span>
        <div className="pay-choices">
          {CHOICES.map(([c, label, icon]) => (
            <button key={c} type="button" className="pay-method" aria-pressed={choice === c} onClick={() => pick(c)}><Icon name={icon as 'check'} size={22} />{label}</button>
          ))}
        </div>
      </div>

      {choice === 'present' && (
        <div className="card card-pad stack" style={{ gap: 10 }}>
          {rows.map((r, i) => (
            <div key={i} className="pay-entry">
              <label className="field"><span>Heure d’arrivée</span><input className="input input-lg num" type="time" name={`from-${i}`} value={r.from} onChange={(e) => set(i, 'from', e.target.value)} /></label>
              <label className="field"><span>Heure de départ</span><input className="input input-lg num" type="time" name={`to-${i}`} value={r.to} onChange={(e) => set(i, 'to', e.target.value)} />
                {!r.to && <span className="field-hint">Vide : encore au travail.</span>}</label>
              {rows.length > 1 && <button className="btn btn-icon btn-danger" aria-label={`Retirer la période ${i + 1}`} title="Retirer" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>}
            </div>
          ))}
          <div className="spread">
            <span className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm" onClick={() => setRows([{ ...(rows[0] ?? {}), from: schedule.start, to: schedule.end }, ...rows.slice(1)])}>Journée normale {schedule.start} → {schedule.end}</button>
              <button className="btn btn-sm" onClick={() => setRows((r) => [...r, { from: schedule.breakEnd, to: schedule.end }])}><Icon name="plus" size={16} />Ajouter une période</button>
            </span>
            <span className="pay-big num">Total : {hours(minutes)}</span>
          </div>
          <span className="field-hint">La pause de {schedule.breakStart} à {schedule.breakEnd} n’est pas comptée.{day.planned === 'conge' ? ` Ce jour était un congé : ces heures seront payées × ${formatCoef(coefs?.leaveCoef ?? 1500)}.`
            : day.planned === 'repos' ? ` Ce jour est un jour de repos : ces heures seront payées × ${formatCoef(coefs?.restCoef ?? 1500)}.` : ''}</span>
        </div>
      )}
      {choice && choice !== 'present' && day.entries.length > 0 && (
        <div className="notice warning"><Icon name="alert" />Les pointages de ce jour seront retirés (ils restent visibles dans l’historique).</div>
      )}
      {choice === 'absence' && <p className="field-hint" style={{ margin: 0 }}>Une journée d’absence est retirée du salaire{dayValue ? ` (${formatAmount(dayValue)} TND)` : ''}.</p>}
      {choice === 'maladie' && <p className="field-hint" style={{ margin: 0 }}>{deductSick ? `Une journée de maladie est retirée du salaire${dayValue ? ` (${formatAmount(dayValue)} TND)` : ''}.` : 'Un jour de maladie ne retire rien du salaire (voir Réglages).'}</p>}
      {choice === 'present' && day.presence === 'a_verifier' && <p className="field-hint" style={{ margin: 0 }}>Ce jour sans pointage était retiré du salaire : en le marquant présent, la journée est rendue.</p>}
      {(choice === 'conge' || choice === 'maladie' || choice === 'absence') && day.planned !== 'repos' &&<p className="field-hint" style={{ margin: 0 }}>Ce jour sera aussi inscrit dans l’onglet Congés. Pour plusieurs jours d’affilée, enregistrez plutôt la période là-bas.</p>}
      {(choice === 'present' || choice === 'repos') && (day.planned === 'absence' || day.planned === 'maladie' || (choice === 'repos' && day.planned === 'conge')) && <p className="field-hint" style={{ margin: 0 }}>Ce jour sera retiré de l’onglet Congés.</p>}

      <ReasonPicker options={DAY_REASONS} value={reason} onChange={setReason} label="Pourquoi cette modification ?" />
      {alert}
    </Modal>
  );
}

const PRIME_REASONS = ['Bon travail', 'Objectif atteint', 'Fête', 'Ancienneté'];
const EDIT_REASONS = ['Mauvais montant', 'Mauvaise date', 'Erreur de saisie'];

function OperationForm({ employeeId, kind, op, month, name, paid, onClose, onSaved }: {
  employeeId: number; kind: PayKind; op: PayOperation | null; month: string; name: string; paid: SalaryPayment | null; onClose: () => void; onSaved: (t: string) => void;
}) {
  const today = todayStr();
  const [f, setF] = useState({
    amount: op?.amount ?? null as Millimes | null,
    day: op?.day ?? (today.slice(0, 7) === month ? today : `${month}-01`),
    period: op?.period ?? month,
    reason: op?.reason ?? '',
    correction: '',
  });
  const { busy, alert, setError, run } = useSave();
  const prime = kind === 'prime';
  const save = () => {
    if (!f.amount || f.amount <= 0) return setError('Indiquez le montant en TND.');
    if (!f.day || !f.period) return setError('Indiquez la date.');
    if (prime && !f.reason.trim()) return setError('Choisissez le motif de la prime.');
    if (op && !f.correction.trim()) return setError('Choisissez pourquoi vous modifiez.');
    void run(async () => {
      const body = { amount: f.amount, day: f.day, period: f.period, reason: f.reason.trim() || null };
      if (op) await call('PUT', `/hr/pay/operations/${op.id}`, { ...body, correction: f.correction.trim() });
      else await call('POST', '/hr/pay/operations', { ...body, employeeId, kind });
      onSaved(op ? `${PAY_KIND_LABELS[kind]} modifiée.` : prime ? `Prime de ${formatAmount(f.amount!)} TND ajoutée.` : `Avance de ${formatAmount(f.amount!)} TND enregistrée.`);
    });
  };
  return (
    <Modal title={op ? `Modifier — ${PAY_KIND_LABELS[kind].toLowerCase()}` : prime ? `Ajouter une prime à ${name}` : `Donner une avance à ${name}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary btn-lg" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      <p className="muted" style={{ margin: 0 }}>{prime ? 'La prime s’ajoute à ce qu’il faut payer.' : 'Écrivez l’argent donné aujourd’hui : il sera retiré une seule fois du salaire.'}</p>
      <label className="field"><span>Montant (TND)</span><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} aria-label="Montant en TND" data-autofocus /></label>
      {prime
        ? <ReasonPicker options={PRIME_REASONS} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} label="Pour quoi ?" />
        : <label className="field"><span>Note (facultatif)</span><input className="input" name="reason" value={f.reason} maxLength={200} placeholder="Ex. : en espèces" onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>}
      <div className="grid-2">
        <label className="field"><span>Date</span><input className="input" type="date" name="day" max={today} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></label>
        <label className="field"><span>{prime ? 'Payée avec le salaire de' : 'Retirée du salaire de'}</span><input className="input" type="month" name="period" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></label>
      </div>
      {paid && f.period === month && (
        <div className="notice warning"><Icon name="alert" />Le salaire de {monthLabel(month)} est déjà payé ({formatAmount(paid.amount)} TND). Cette {prime ? 'prime' : 'avance'} changera le montant : choisissez peut-être le mois suivant.</div>
      )}
      {op && <ReasonPicker options={EDIT_REASONS} value={f.correction} onChange={(v) => setF({ ...f, correction: v })} label="Pourquoi modifier ?" />}
      {alert}
    </Modal>
  );
}

function CancelForm({ op, onClose, onSaved }: { op: PayOperation; onClose: () => void; onSaved: (t: string) => void }) {
  const [reason, setReason] = useState('');
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!reason.trim()) return setError('Choisissez pourquoi vous supprimez.');
    void run(async () => { await call('POST', `/hr/pay/operations/${op.id}/cancel`, { reason: reason.trim() }); onSaved(`${PAY_KIND_LABELS[op.kind]} supprimée.`); });
  };
  return (
    <Modal title={`Supprimer — ${PAY_KIND_LABELS[op.kind].toLowerCase()} de ${formatAmount(op.amount)} TND`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Retour</button><button className="btn btn-danger btn-lg" disabled={busy} onClick={save}><Icon name="trash" size={18} />Supprimer</button></>}>
      <p style={{ margin: 0 }}>Elle ne comptera plus dans ce qu’il faut payer. Elle reste visible, barrée, avec le motif.</p>
      <ReasonPicker options={['Erreur de saisie', 'En double', 'Annulée par le patron']} value={reason} onChange={setReason} />
      {alert}
    </Modal>
  );
}

function PaySettingsForm({ settings, onClose, onSaved }: { settings: PayrollSettings; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ schedule: settings.schedule, workDays: settings.workDays, leave: formatCoef(settings.leaveCoef), rest: formatCoef(settings.restCoef), sick: settings.deductSick, ot: settings.overtimeCoef === null ? '' : formatCoef(settings.overtimeCoef) });
  const { busy, alert, setError, run } = useSave();
  const sch = (k: keyof WorkSchedule, v: string) => setF((x) => ({ ...x, schedule: { ...x.schedule, [k]: v } }));
  const day = scheduleMinutes(f.schedule);
  const save = () => {
    const leaveCoef = parseCoef(f.leave);
    const overtimeCoef = f.ot.trim() ? parseCoef(f.ot) : null;
    const restCoef = parseCoef(f.rest);
    if (leaveCoef === null || leaveCoef < 1000) return setError('Jour de congé travaillé : écrivez un nombre comme 1,5.');
    if (restCoef === null || restCoef < 1000) return setError('Jour de repos travaillé : écrivez un nombre comme 1,5.');
    if (f.ot.trim() && (overtimeCoef === null || overtimeCoef < 1000)) return setError('Heures supplémentaires : écrivez un nombre comme 1,25, ou laissez vide.');
    void run(async () => {
      await call('PUT', '/hr/pay/settings', { schedule: f.schedule, weeksPerMonth: settings.weeksPerMonth, workDays: f.workDays, leaveCoef, restCoef, overtimeCoef, deductSick: f.sick });
      onSaved();
    });
  };
  const toggleDay = (d: number) => setF((x) => ({ ...x, workDays: x.workDays.includes(d) ? x.workDays.filter((y) => y !== d) : [...x.workDays, d].sort() }));
  const perDay = day > 0 && day % 60 === 0 ? day / 60 : null;
  return (
    <Modal title="Réglages de la paie" onClose={onClose} locked={busy} wide
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary btn-lg" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      <div className="field"><span>Horaires normaux</span>
        <div className="pay-schedule">
          <span>Le matin de</span><input className="input num" type="time" name="start" value={f.schedule.start} onChange={(e) => sch('start', e.target.value)} />
          <span>à</span><input className="input num" type="time" name="breakStart" value={f.schedule.breakStart} onChange={(e) => sch('breakStart', e.target.value)} />
          <span>L’après-midi de</span><input className="input num" type="time" name="breakEnd" value={f.schedule.breakEnd} onChange={(e) => sch('breakEnd', e.target.value)} />
          <span>à</span><input className="input num" type="time" name="end" value={f.schedule.end} onChange={(e) => sch('end', e.target.value)} />
        </div>
        <span className="field-hint">= <strong>{perDay ? `${perDay} h` : hours(Math.max(0, day))}</strong> de travail par jour. La pause de {f.schedule.breakStart} à {f.schedule.breakEnd} n’est jamais comptée.</span>
      </div>
      <div className="field"><span>Jours de travail</span>
        <div className="chips">
          {[1, 2, 3, 4, 5, 6, 7].map((d) => <button key={d} type="button" className="chip" aria-pressed={f.workDays.includes(d)} onClick={() => toggleDay(d)}>{WEEKDAY_LABELS[d]}</button>)}
        </div>
        <span className="field-hint">= <strong>{perDay ? perDay * f.workDays.length : '—'} h</strong> par semaine. Au-delà, ce sont des heures supplémentaires.</span>
      </div>
      <div className="grid-3">
        <label className="field"><span>Jour de congé travaillé : payé ×</span><input className="input num" name="leaveCoef" inputMode="decimal" value={f.leave} onChange={(e) => setF({ ...f, leave: e.target.value })} />
          <span className="field-hint">1,5 = une fois et demie le prix d’une heure.</span></label>
        <label className="field"><span>Jour de repos travaillé : payé ×</span><input className="input num" name="restCoef" inputMode="decimal" value={f.rest} onChange={(e) => setF({ ...f, rest: e.target.value })} />
          <span className="field-hint">Jour hors des jours de travail ci-dessus (dimanche…).</span></label>
        <label className="field"><span>Heures supplémentaires : payées ×</span><input className="input num" name="overtimeCoef" inputMode="decimal" value={f.ot} placeholder="Pas encore décidé" onChange={(e) => setF({ ...f, ot: e.target.value })} />
          <span className="field-hint">Laissez vide si ce n’est pas encore décidé : les heures sont comptées, le montant attend.</span></label>
      </div>
      <div className="field"><span>Jours non travaillés</span>
        <span className="field-hint">Une absence ou un jour de travail sans pointage retire une journée du salaire : salaire ÷ {settings.weeksPerMonth} semaines ÷ {f.workDays.length} jours{f.workDays.length ? ` (1 200 TND → ${formatAmount(Math.round(1_200_000 / (settings.weeksPerMonth * f.workDays.length)))} TND)` : ''}. Le congé et le repos ne retirent rien.</span>
        <label className="check"><input type="checkbox" name="deductSick" checked={f.sick} onChange={(e) => setF({ ...f, sick: e.target.checked })} />Retirer aussi les jours de maladie</label>
      </div>
      <div className="notice info"><Icon name="info" />
        <div><strong>Prix d’une heure = salaire du mois ÷ {settings.weeksPerMonth} ÷ {perDay ?? settings.hoursPerDay}</strong>
          Exemple : 1 200 TND ÷ {settings.weeksPerMonth} ÷ {perDay ?? settings.hoursPerDay} = {formatAmount(Math.round(1_200_000 / (settings.weeksPerMonth * (perDay ?? settings.hoursPerDay))))} TND.</div>
      </div>
      {alert}
    </Modal>
  );
}

/** État du salaire du mois : payé (avec date, montant, moyen) ou bouton pour le marquer payé. */
function SalaryStatus({ summary: s, month, onPay, onUnpay }: { summary: PaySummary; month: string; onPay: () => void; onUnpay: (p: SalaryPayment) => void }) {
  const p = s.paid;
  if (!p) {
    return (
      <button className="btn btn-lg pay-mark" onClick={onPay} disabled={s.balance === null || s.balance <= 0}>
        <Icon name="check" size={22} />Marquer le salaire comme payé
      </button>
    );
  }
  const diff = s.balance === null ? 0 : s.balance - p.amount;
  return (
    <div className="notice success pay-paid-card"><Icon name="check" />
      <div>
        <strong>Salaire de {monthLabel(month)} payé</strong>
        <span className="num">{formatAmount(p.amount)} TND · {SALARY_METHOD_LABELS[p.method].toLowerCase()} · le {dateOnly(p.paidOn)} · par {p.userName ?? '—'}</span>
        {p.note && <div>{p.note}</div>}
        {diff !== 0 && <div className="text-warning" style={{ marginTop: 6 }}><strong>Le montant a changé depuis :</strong> {diff > 0 ? `il reste ${formatAmount(diff)} TND à donner` : `${formatAmount(-diff)} TND payés en trop`}.</div>}
        <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => onUnpay(p)}>Annuler ce paiement</button>
      </div>
    </div>
  );
}

const METHOD_ICONS: Record<SalaryMethod, 'cash' | 'card' | 'receipt'> = { especes: 'cash', virement: 'card', cheque: 'receipt' };

function SalaryForm({ employeeId, name, month, summary, onClose, onSaved }: {
  employeeId: number; name: string; month: string; summary: PaySummary; onClose: () => void; onSaved: (t: string) => void;
}) {
  const today = todayStr();
  const [f, setF] = useState({ amount: summary.balance as Millimes | null, paidOn: today, method: 'especes' as SalaryMethod, note: '' });
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!f.amount || f.amount <= 0) return setError('Indiquez le montant payé en TND.');
    if (!f.paidOn) return setError('Indiquez la date du paiement.');
    void run(async () => {
      await call('POST', '/hr/pay/salaries', { employeeId, period: month, amount: f.amount, paidOn: f.paidOn, method: f.method, note: f.note.trim() || null });
      onSaved(`Salaire de ${monthLabel(month)} marqué payé : ${formatAmount(f.amount!)} TND.`);
    });
  };
  return (
    <Modal title={`Payer le salaire de ${name} — ${monthLabel(month)}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary btn-lg" disabled={busy} onClick={save}><Icon name="check" size={18} />C’est payé</button></>}>
      {summary.pending.length > 0 && (
        <div className="notice warning"><Icon name="alert" />
          <div><strong>{summary.pending.length} point{summary.pending.length > 1 ? 's' : ''} à vérifier</strong>Vous pouvez quand même payer ; le montant pourra changer si vous corrigez un jour ensuite.</div>
        </div>
      )}
      <label className="field"><span>Montant payé (TND)</span><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} aria-label="Montant payé en TND" data-autofocus />
        {summary.balance !== null && <span className="field-hint">Montant calculé : {formatAmount(summary.balance)} TND.</span>}</label>
      <div className="field"><span>Payé en</span>
        <div className="pay-choices" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
          {SALARY_METHODS.map((m) => <button key={m} type="button" className="pay-method" aria-pressed={f.method === m} onClick={() => setF({ ...f, method: m })}><Icon name={METHOD_ICONS[m]} size={22} />{SALARY_METHOD_LABELS[m]}</button>)}
        </div>
      </div>
      <div className="grid-2">
        <label className="field"><span>Date du paiement</span><input className="input" type="date" name="paidOn" max={today} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></label>
        <label className="field"><span>Note (facultatif)</span><input className="input" name="note" value={f.note} maxLength={200} placeholder="Ex. : signé par l’employé" onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      </div>
      {alert}
    </Modal>
  );
}

function UnpayForm({ payment, onClose, onSaved }: { payment: SalaryPayment; onClose: () => void; onSaved: (t: string) => void }) {
  const [reason, setReason] = useState('');
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!reason.trim()) return setError('Choisissez pourquoi vous annulez.');
    void run(async () => { await call('POST', `/hr/pay/salaries/${payment.id}/cancel`, { reason: reason.trim() }); onSaved('Paiement annulé : le salaire n’est plus marqué payé.'); });
  };
  return (
    <Modal title={`Annuler le paiement de ${formatAmount(payment.amount)} TND`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Retour</button><button className="btn btn-danger btn-lg" disabled={busy} onClick={save}><Icon name="x" size={18} />Annuler le paiement</button></>}>
      <p style={{ margin: 0 }}>Le salaire de {monthLabel(payment.period)} ne sera plus marqué payé. Ce paiement reste visible, barré, avec le motif.</p>
      <ReasonPicker options={['Erreur de saisie', 'Mauvais montant', 'Mauvais mois']} value={reason} onChange={setReason} />
      {alert}
    </Modal>
  );
}

type MySalary = {
  employee: { id: number; name: string; position: string | null } | null;
  settings?: { schedule: WorkSchedule; weeklyHours: number };
  summary?: PaySummary; weeks?: PlanWeek[]; operations?: PayOperation[]; payments?: SalaryPayment[];
};

/** « Mon salaire » : chaque employé relié à un compte voit son salaire, ses jours, ses primes et avances. Lecture seule. */
export function MySalaryDialog({ onClose }: { onClose: () => void }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [data, setData] = useState<MySalary | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    let live = true;
    setData(null);
    call<MySalary>('GET', `/hr/pay/me?month=${month}`).then((d) => { if (live) { setData(d); setFailed(''); } }).catch((e) => live && setFailed(errorMessage(e)));
    return () => { live = false; };
  }, [month]);
  const s = data?.summary;
  return (
    <Modal title="Mon salaire" onClose={onClose} wide footer={<button className="btn btn-primary" onClick={onClose}>Fermer</button>}>
      <div className="spread"><span className="muted">{data?.employee ? data.employee.name : ' '}</span><MonthNav month={month} onChange={setMonth} /></div>
      {!data && (failed ? <div className="notice danger"><Icon name="alert" />{failed}</div> : <div className="empty"><div className="spinner" />Chargement…</div>)}
      {data && !data.employee && (
        <div className="empty"><Icon name="user" size={32} /><strong>Votre compte n’est pas relié à une fiche employé</strong><span>Demandez au responsable de vous relier dans Personnel → Équipe.</span></div>
      )}
      {s && data?.settings && (
        <div className="stack" style={{ gap: 16 }}>
          <section className="card pay-hero">
            <div className="pay-hero-k">Mon salaire de {monthLabel(month)}</div>
            <div className="pay-hero-v num">{s.balance === null ? '—' : formatAmount(s.balance)}<small> TND</small></div>
            <dl className="pay-lines">
              <dt>Salaire {s.payType === 'mois' ? 'du mois' : `(${hours(s.minutes.worked)})`}</dt><dd className="num">{tnd(s.base)}</dd>
              {s.additional > 0 && <><dt>+ Heures supplémentaires et majorées ({hours(s.lines.reduce((t, l) => t + l.minutes, 0))})</dt><dd className="num">{tnd(s.additional)}</dd></>}
              <dt>+ Primes</dt><dd className="num">{tnd(s.bonuses)}</dd>
              <dt>− Avances reçues</dt><dd className="num">{tnd(s.advances)}</dd>
              {s.deduction.amount > 0 && <><dt>− Jours non travaillés ({daysText(s)})</dt><dd className="num">{tnd(s.deduction.amount)}</dd></>}
            </dl>
            {s.paid
              ? <div className="notice success" style={{ marginTop: 12 }}><Icon name="check" /><div><strong>Payé le {dateOnly(s.paid.paidOn)}</strong>{formatAmount(s.paid.amount)} TND en {SALARY_METHOD_LABELS[s.paid.method].toLowerCase()}.</div></div>
              : <div className="notice info" style={{ marginTop: 12 }}><Icon name="clock" /><div><strong>Pas encore payé</strong>Montant estimé, avant CNSS et impôts. Il peut changer jusqu’à la fin du mois.</div></div>}
          </section>
          {(data.operations ?? []).length > 0 && (
            <section className="stack" style={{ gap: 8 }}>
              <h2 className="pay-h2" style={{ margin: 0 }}>Mes primes et avances</h2>
              <div className="pay-ops">
                {data.operations!.map((o) => (
                  <div key={o.id} className="card pay-op">
                    <span className={`badge ${o.kind === 'prime' ? 'ok' : 'info'}`}>{PAY_KIND_LABELS[o.kind]}</span>
                    <strong className="num pay-op-amount">{o.kind === 'avance' ? '− ' : '+ '}{formatAmount(o.amount)} TND</strong>
                    <span className="pay-op-text">{o.reason ?? '—'}<small>le {dateOnly(o.day)}</small></span>
                    <span />
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="stack" style={{ gap: 8 }}>
            <div className="spread"><h2 className="pay-h2" style={{ margin: 0 }}>Mes jours</h2><span className="muted">{hours(s.minutes.worked)} travaillées · horaires {scheduleText(data.settings.schedule)}</span></div>
            {data.weeks!.map((w) => <WeekBlock key={w.monday} week={w} weeklyHours={data.settings!.weeklyHours} />)}
          </section>
          <p className="field-hint" style={{ margin: 0 }}>Une erreur dans vos heures ? Parlez au responsable : il peut corriger la journée.</p>
        </div>
      )}
    </Modal>
  );
}
