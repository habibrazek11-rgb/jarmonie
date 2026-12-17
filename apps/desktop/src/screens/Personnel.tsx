import { useCallback, useEffect, useState } from 'react';
import { ROLE_LABELS,
  formatAmount, formatMinutes, LEAVE_KINDS, LEAVE_LABELS,
  type BoardEmployee, type HrAccount, type Employee, type Leave, type LeaveKind, type Millimes, type MonthRow, type TimeEntry,
} from '@jarmonie/shared';
import { useSession, useSync } from '../session';
import { AccountPicker } from '../components/AccountPicker';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { staffDoc } from '../lib/exports';
import { PasswordInput } from '../components/PasswordInput';
import { Modal } from '../components/Modal';
import { MoneyInput } from '../components/MoneyInput';
import { RefreshButton } from '../components/RefreshButton';
import { call, errorMessage } from '../lib/api';

type Tab = 'jour' | 'mois' | 'pointages' | 'conges' | 'equipe';
const TABS: [Tab, string][] = [['jour', 'Aujourd’hui'], ['mois', 'Heures du mois'], ['pointages', 'Pointages'], ['conges', 'Congés'], ['equipe', 'Équipe']];

const TZ = 'Africa/Tunis';
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hourCycle: 'h23', ...o });
const timeFmt = fmt({ hour: '2-digit', minute: '2-digit' });
const dayFmt = fmt({ weekday: 'short', day: '2-digit', month: 'short' });
const time = (iso: string) => timeFmt.format(new Date(iso));
const day = (iso: string) => dayFmt.format(new Date(iso));
/** Jour AAAA-MM-JJ → affichage, sans décalage de fuseau. */
const dateOnly = (d: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${d}T00:00:00Z`));
/** Champ « datetime-local » à l'heure de Tunis (UTC+1 toute l'année), quel que soit le réglage du PC. */
const toField = (iso: string) => new Date(Date.parse(iso) + 3600_000).toISOString().slice(0, 16);
const fromField = (v: string) => new Date(`${v}:00+01:00`).toISOString();
const todayStr = () => toField(new Date().toISOString()).slice(0, 10);
const monthLabel = (m: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-01T00:00:00Z`));
const shiftMonth = (m: string, n: number) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

type Dialog =
  | { kind: 'pin'; person: BoardEmployee; action: 'in' | 'out' }
  | { kind: 'employee'; employee: Employee | null }
  | { kind: 'entry'; entry: TimeEntry | null }
  | { kind: 'leave' };

export function PersonnelScreen() {
  const s = useSession();
  const toast = useToast();
  const manager = s.can('hr.manage');
  const [tab, setTab] = useState<Tab>('jour');
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const [board, setBoard] = useState<BoardEmployee[] | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [rows, setRows] = useState<MonthRow[] | null>(null);
  const [entries, setEntries] = useState<TimeEntry[] | null>(null);
  const [leaves, setLeaves] = useState<Leave[] | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');

  const load = useCallback(async () => {
    try {
      const [b, e, m, t, l] = await Promise.all([
        call<{ employees: BoardEmployee[] }>('GET', '/hr/board'),
        ...(manager ? [
          call<{ employees: Employee[] }>('GET', '/hr/employees'),
          call<{ rows: MonthRow[] }>('GET', `/hr/month?month=${month}`),
          call<{ entries: TimeEntry[] }>('GET', `/hr/entries?month=${month}`),
          call<{ leaves: Leave[] }>('GET', '/hr/leaves'),
        ] as const : []),
      ]);
      setBoard(b.employees);
      if (e) setEmployees(e.employees);
      if (m) setRows(m.rows);
      if (t) setEntries(t.entries);
      if (l) setLeaves(l.leaves);
      setFailed('');
      return true;
    } catch (err) {
      setFailed(errorMessage(err));
      toast('error', errorMessage(err));
      return false;
    }
  }, [manager, month, toast]);
  useEffect(() => { void load(); }, [load]);
  useSync(load);
  // Heures du jour : elles avancent même sans nouveau pointage.
  useEffect(() => {
    const t = setInterval(() => { call<{ employees: BoardEmployee[] }>('GET', '/hr/board').then((r) => setBoard(r.employees), () => undefined); }, 120_000);
    return () => clearInterval(t);
  }, []);

  const clocked = (p: BoardEmployee, action: 'in' | 'out') => {
    toast('success', action === 'in' ? `Bonjour ${p.name}, arrivée enregistrée.` : `Au revoir ${p.name}, départ enregistré.`);
    setDialog(null);
    void load();
  };
  const clock = async (p: BoardEmployee) => {
    const action = p.openSince ? 'out' : 'in';
    if (!manager) return setDialog({ kind: 'pin', person: p, action });
    setBusy(true);
    try {
      await call('POST', '/hr/clock', { employeeId: p.id, action });
      clocked(p, action);
    } catch (e) {
      toast('error', errorMessage(e));
      void load();
    } finally {
      setBusy(false);
    }
  };
  const saved = (text: string) => { toast('success', text); setDialog(null); void load(); };
  const removeLeave = async (l: Leave) => {
    try {
      await call('DELETE', `/hr/leaves/${l.id}`);
      saved(`${LEAVE_LABELS[l.kind]} de ${l.employeeName} supprimé.`);
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const present = board?.filter((p) => p.openSince).length ?? 0;
  const toFix = board?.filter((p) => p.forgottenSince) ?? [];
  const active = employees.filter((e) => e.active);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Équipe</div>
          <h1>{manager ? 'Personnel' : 'Pointage'}</h1>
          <div className="sub">{manager ? 'Pointage, heures du mois, congés et fiches des employés' : 'Touchez votre nom, puis saisissez votre code'}</div>
        </div>
        <div className="actions">
          {manager && <DownloadButton disabled={!rows || !entries || !leaves} build={() => staffDoc({ monthLabel: monthLabel(month), employees, rows: rows!, entries: entries!, leaves: leaves! })} />}
          <RefreshButton onRefresh={load} done="Personnel à jour." />
          {manager && tab === 'pointages' && <button className="btn btn-primary" disabled={!active.length} onClick={() => setDialog({ kind: 'entry', entry: null })}><Icon name="plus" size={18} />Ajouter un pointage</button>}
          {manager && tab === 'conges' && <button className="btn btn-primary" disabled={!active.length} onClick={() => setDialog({ kind: 'leave' })}><Icon name="plus" size={18} />Ajouter un congé</button>}
          {manager && (tab === 'equipe' || tab === 'jour') && <button className="btn btn-primary" onClick={() => setDialog({ kind: 'employee', employee: null })}><Icon name="plus" size={18} />Nouvel employé</button>}
        </div>
      </div>
      <div className="page-body">
        {manager && (
          <div className="toolbar">
            <div className="seg" role="group" aria-label="Rubrique">
              {TABS.map(([t, label]) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{label}</button>)}
            </div>
            {(tab === 'mois' || tab === 'pointages') && (
              <div className="row month-nav">
                <button className="btn btn-icon" aria-label="Mois précédent" onClick={() => setMonth((m) => shiftMonth(m, -1))}><Icon name="arrowLeft" size={18} /></button>
                <strong>{monthLabel(month)}</strong>
                <button className="btn btn-icon" aria-label="Mois suivant" disabled={month >= todayStr().slice(0, 7)} onClick={() => setMonth((m) => shiftMonth(m, 1))}><Icon name="arrowRight" size={18} /></button>
              </div>
            )}
          </div>
        )}

        {tab === 'jour' && (
          <>
            {manager && toFix.length > 0 && (
              <div className="notice warning" style={{ marginBottom: 14 }}><Icon name="alert" />
                <div><strong>Départ oublié : {toFix.map((p) => `${p.name} (${day(p.forgottenSince!)})`).join(', ')}</strong>Ces heures ne sont pas comptées tant que le départ n’est pas corrigé.</div>
                <button className="btn btn-sm push-right" onClick={() => { setMonth(toField(toFix[0]!.forgottenSince!).slice(0, 7)); setTab('pointages'); }}>Corriger</button>
              </div>
            )}
            {board === null && (failed
              ? <div className="empty"><Icon name="alert" size={32} /><strong>Le personnel n’a pas pu être chargé</strong><span>{failed}</span><button className="btn" onClick={() => void load()}><Icon name="refresh" size={16} />Réessayer</button></div>
              : <div className="empty"><div className="spinner" />Chargement…</div>)}
            {board?.length === 0 && (
              <div className="empty"><Icon name="users" size={36} /><strong>Aucun employé</strong>
                <span>{manager ? 'Ajoutez votre équipe : chacun pourra pointer son arrivée et son départ.' : 'Le responsable doit d’abord créer les fiches des employés.'}</span></div>
            )}
            {!!board?.length && <p className="muted" style={{ margin: '0 0 12px' }}>{present} présent{present > 1 ? 's' : ''} sur {board.length}</p>}
            <div className="team-grid">
              {board?.map((p) => (
                <article key={p.id} className="card card-pad team-card" data-in={!!p.openSince || undefined} aria-label={p.name}>
                  <div className="row">
                    <span className="avatar">{initials(p.name)}</span>
                    <div><div className="cell-title">{p.name}</div><div className="cell-sub">{p.position ?? 'Employé'}</div></div>
                  </div>
                  <div className="spread">
                    {p.openSince ? <span className="till-pill"><span className="dot" />Présent depuis {time(p.openSince)}</span>
                      : p.leave ? <span className="badge low">{LEAVE_LABELS[p.leave]}</span>
                        : <span className="badge neutral">Absent</span>}
                    <span className="num muted">{formatMinutes(p.todayMinutes)}</span>
                  </div>
                  <button className={`btn btn-block ${p.openSince ? '' : 'btn-primary'}`} disabled={busy || (!manager && !p.hasPin)} onClick={() => void clock(p)}>
                    <Icon name={p.openSince ? 'logout' : 'clock'} size={18} />{p.openSince ? 'Pointer le départ' : 'Pointer l’arrivée'}
                  </button>
                  {!p.hasPin && <span className="field-hint">{manager ? 'Sans code : seul un responsable peut pointer pour cette personne.' : 'Code à demander au responsable.'}</span>}
                </article>
              ))}
            </div>
          </>
        )}

        {tab === 'mois' && (
          <>
            <table className="table">
              <thead><tr><th>Employé</th><th className="right">Jours travaillés</th><th className="right">Heures</th><th>Congés et absences</th><th className="right">Taux</th><th className="right">Salaire estimé (TND)</th></tr></thead>
              <tbody>
                {rows?.map((r) => (
                  <tr key={r.employeeId}>
                    <td><div className="cell-title">{r.name}</div><div className="cell-sub">{r.position}</div></td>
                    <td className="right num">{r.daysWorked}</td>
                    <td className="right num"><strong>{formatMinutes(r.minutes)}</strong>{r.toFix > 0 && <div><span className="badge low"><Icon name="alert" size={12} />{r.toFix} à corriger</span></div>}</td>
                    <td>{LEAVE_KINDS.filter((k) => r.leaveDays[k]).map((k) => `${LEAVE_LABELS[k]} : ${r.leaveDays[k]} j`).join(' · ') || <span className="muted">—</span>}</td>
                    <td className="right num muted">{r.payRate === null ? '—' : `${formatAmount(r.payRate)} / ${r.payType}`}</td>
                    <td className="right num"><strong>{r.estimate === null ? '—' : formatAmount(r.estimate)}</strong></td>
                  </tr>
                ))}
                {rows?.length === 0 && <tr><td colSpan={6}><div className="empty">Aucun employé.</div></td></tr>}
              </tbody>
            </table>
            <p className="field-hint">Estimation avant cotisations (CNSS), impôts, primes et heures supplémentaires. Au mois : salaire de base, absences non déduites.</p>
          </>
        )}

        {tab === 'pointages' && (
          <table className="table">
            <thead><tr><th>Employé</th><th>Jour</th><th>Arrivée</th><th>Départ</th><th className="right">Durée</th><th>Remarque</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {entries?.map((t) => (
                <tr key={t.id}>
                  <td className="cell-title">{t.employeeName}</td>
                  <td>{day(t.clockIn)}</td>
                  <td className="num">{time(t.clockIn)}</td>
                  <td className="num">{t.clockOut ? time(t.clockOut) : t.forgotten || Date.now() - Date.parse(t.clockIn) > 16 * 3600_000 ? <span className="badge low"><Icon name="alert" size={12} />Oublié</span> : <span className="badge ok">En cours</span>}</td>
                  <td className="right num">{t.clockOut ? formatMinutes(t.minutes) : '—'}</td>
                  <td className="cell-sub">{[t.corrected && `Saisi par ${t.userName ?? 'un responsable'}`, t.note].filter(Boolean).join(' · ')}</td>
                  <td className="right"><button className="btn btn-sm" onClick={() => setDialog({ kind: 'entry', entry: t })}><Icon name="edit" size={16} />Corriger</button></td>
                </tr>
              ))}
              {entries?.length === 0 && <tr><td colSpan={7}><div className="empty">Aucun pointage ce mois-ci.</div></td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'conges' && (
          <table className="table">
            <thead><tr><th>Employé</th><th>Type</th><th>Du</th><th>Au</th><th>Note</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {leaves?.map((l) => (
                <tr key={l.id}>
                  <td className="cell-title">{l.employeeName}</td>
                  <td><span className={`badge ${l.kind === 'conge' ? 'ok' : 'low'}`}>{LEAVE_LABELS[l.kind]}</span></td>
                  <td>{dateOnly(l.fromDay)}</td><td>{dateOnly(l.toDay)}</td><td className="cell-sub">{l.note}</td>
                  <td className="right"><button className="btn btn-sm btn-icon btn-danger" title="Supprimer" aria-label={`Supprimer : ${l.employeeName}, ${dateOnly(l.fromDay)}`} onClick={() => void removeLeave(l)}><Icon name="trash" size={16} /></button></td>
                </tr>
              ))}
              {leaves?.length === 0 && <tr><td colSpan={6}><div className="empty">Aucun congé enregistré.</div></td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'equipe' && (
          <table className="table users-table">
            <thead><tr><th>Employé</th><th>Téléphone</th><th>Embauche</th><th className="right">Salaire (TND)</th><th>Code</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {employees.map((e) => (
                <tr key={e.id} className={e.active ? '' : 'inactive'}>
                  <td><div className="row"><span className="avatar">{initials(e.name)}</span><div><div className="cell-title">{e.name} {!e.active && <span className="badge neutral">Parti</span>}</div><div className="cell-sub">{[e.position, e.username ? `compte ${e.username}` : 'sans compte'].filter(Boolean).join(' · ')}</div></div></div></td>
                  <td className="num">{e.phone ?? '—'}</td>
                  <td>{e.hiredOn ? dateOnly(e.hiredOn) : '—'}</td>
                  <td className="right num">{e.payRate === null ? '—' : `${formatAmount(e.payRate)} / ${e.payType}`}</td>
                  <td>{e.hasPin ? <span className="badge ok"><Icon name="lock" size={12} />Défini</span> : <span className="badge low">À créer</span>}</td>
                  <td className="right"><button className="btn btn-sm" onClick={() => setDialog({ kind: 'employee', employee: e })}><Icon name="edit" size={16} />Modifier</button></td>
                </tr>
              ))}
              {!employees.length && <tr><td colSpan={6}><div className="empty">Aucun employé.</div></td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {dialog?.kind === 'pin' && <PinDialog person={dialog.person} action={dialog.action} onClose={() => setDialog(null)} onDone={() => clocked(dialog.person, dialog.action)} />}
      {dialog?.kind === 'employee' && <EmployeeForm employee={dialog.employee} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'entry' && <EntryForm entry={dialog.entry} employees={active} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'leave' && <LeaveForm employees={active} onClose={() => setDialog(null)} onSaved={saved} />}
    </div>
  );
}

/** Enregistrement d'une fenêtre : état occupé et message d'erreur. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return { busy, error, setError, run, alert: error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div> };
}

function PinDialog({ person, action, onClose, onDone }: { person: BoardEmployee; action: 'in' | 'out'; onClose: () => void; onDone: () => void }) {
  const [pin, setPin] = useState('');
  const { busy, alert, run } = useSave();
  const save = () => pin.length >= 4 && !busy && run(async () => {
    try {
      await call('POST', '/hr/clock', { employeeId: person.id, action, pin });
    } catch (e) {
      setPin('');
      throw e;
    }
    onDone();
  });
  return (
    <Modal title={`${action === 'in' ? 'Arrivée' : 'Départ'} — ${person.name}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={pin.length < 4 || busy} onClick={() => void save()}><Icon name="check" size={18} />Valider</button></>}>
      <label className="field"><span>Votre code de pointage</span>
        <PasswordInput className="input num input-lg" inputMode="numeric" autoComplete="off" value={pin} data-autofocus
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
      </label>
      {alert}
    </Modal>
  );
}

function EmployeeForm({ employee, onClose, onSaved }: { employee: Employee | null; onClose: () => void; onSaved: (text: string) => void }) {
  const [accounts, setAccounts] = useState<HrAccount[]>([]);
  useEffect(() => { call<{ accounts: HrAccount[] }>('GET', '/hr/accounts').then((r) => setAccounts(r.accounts), (e) => setError(errorMessage(e))); }, []);
  const [f, setF] = useState({
    userId: employee?.userId ?? null as number | null,
    name: employee?.name ?? '', position: employee?.position ?? '', phone: employee?.phone ?? '', hiredOn: employee?.hiredOn ?? '',
    payType: employee?.payType ?? 'heure' as Employee['payType'], payRate: employee?.payRate ?? null as Millimes | null,
    active: employee?.active ?? true, note: employee?.note ?? '', pin: '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!f.name.trim()) return setError('Le nom est obligatoire.');
    if (f.pin && f.pin.length < 4) return setError('Code de pointage : 4 à 6 chiffres.');
    void run(async () => {
      const { pin, ...rest } = f;
      const body = { ...rest, hiredOn: f.hiredOn || null, ...(pin ? { pin } : {}) };
      if (employee) await call('PUT', `/hr/employees/${employee.id}`, body);
      else await call('POST', '/hr/employees', body);
      onSaved(employee ? 'Fiche modifiée.' : `${f.name.trim()} ajouté à l’équipe.`);
    });
  };
  const remove = () => void run(async () => { await call('DELETE', `/hr/employees/${employee!.id}`); onSaved('Fiche supprimée.'); });
  return (
    <Modal title={employee ? `Modifier — ${employee.name}` : 'Nouvel employé'} onClose={onClose} locked={busy} wide
      footer={<>
        {employee && <button className="btn btn-danger push-left" disabled={busy} onClick={remove}><Icon name="trash" size={18} />Supprimer</button>}
        <button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="grid-2">
          <AccountPicker accounts={accounts} name={f.name} userId={f.userId} employeeId={employee?.id}
            onChange={(name, a) => setF((x) => ({ ...x, name, userId: a?.id ?? null, position: a && !x.position ? ROLE_LABELS[a.role] : x.position }))} />
          <label className="field"><span>Poste</span><input className="input" name="position" value={f.position} maxLength={60} placeholder="Serveur, barista…" onChange={(e) => set('position', e.target.value)} /></label>
          <label className="field"><span>Téléphone</span><input className="input" value={f.phone} maxLength={40} onChange={(e) => set('phone', e.target.value)} /></label>
          <label className="field"><span>Date d’embauche</span><input className="input" type="date" value={f.hiredOn} onChange={(e) => set('hiredOn', e.target.value)} /></label>
          <label className="field"><span>Payé</span>
            <select className="select" value={f.payType} onChange={(e) => set('payType', e.target.value as Employee['payType'])}><option value="heure">À l’heure</option><option value="mois">Au mois</option></select>
          </label>
          <label className="field"><span>{f.payType === 'heure' ? 'Taux horaire (TND)' : 'Salaire mensuel (TND)'}</span><MoneyInput value={f.payRate} onChange={(v) => set('payRate', v)} aria-label="Salaire en TND" /></label>
          <label className="field"><span>{employee?.hasPin ? 'Nouveau code de pointage (vide : inchangé)' : 'Code de pointage'}</span>
            <input className="input num" name="pin" inputMode="numeric" autoComplete="off" value={f.pin} placeholder="4 à 6 chiffres" onChange={(e) => set('pin', e.target.value.replace(/\D/g, '').slice(0, 6))} />
            <span className="field-hint">À donner à cette personne seulement.</span>
          </label>
          <label className="field"><span>Note</span><input className="input" value={f.note} maxLength={300} onChange={(e) => set('note', e.target.value)} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />Dans l’équipe (décochez quand la personne quitte la boutique)</label>
        {alert}
        <button hidden />
      </form>
    </Modal>
  );
}

function EntryForm({ entry, employees, onClose, onSaved }: { entry: TimeEntry | null; employees: Employee[]; onClose: () => void; onSaved: (text: string) => void }) {
  const [employeeId, setEmployeeId] = useState(entry?.employeeId ?? employees[0]?.id ?? 0);
  const [from, setFrom] = useState(entry ? toField(entry.clockIn) : `${todayStr()}T08:00`);
  const [to, setTo] = useState(entry?.clockOut ? toField(entry.clockOut) : '');
  const [note, setNote] = useState(entry?.note ?? '');
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!from) return setError('Indiquez l’heure d’arrivée.');
    void run(async () => {
      // Heure non modifiée : valeur d'origine renvoyée telle quelle, avec ses secondes.
      const keep = (v: string, old?: string | null) => (old && toField(old) === v ? old : fromField(v));
      const body = { employeeId, clockIn: keep(from, entry?.clockIn), clockOut: to ? keep(to, entry?.clockOut) : null, note };
      if (entry) await call('PUT', `/hr/entries/${entry.id}`, body);
      else await call('POST', '/hr/entries', body);
      onSaved('Pointage enregistré.');
    });
  };
  const remove = () => void run(async () => { await call('DELETE', `/hr/entries/${entry!.id}`); onSaved('Pointage supprimé.'); });
  return (
    <Modal title={entry ? `Corriger — ${entry.employeeName}` : 'Ajouter un pointage'} onClose={onClose} locked={busy}
      footer={<>
        {entry && <button className="btn btn-danger push-left" disabled={busy} onClick={remove}><Icon name="trash" size={18} />Supprimer</button>}
        <button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      {!entry && <label className="field"><span>Employé</span><select className="select" value={employeeId} onChange={(e) => setEmployeeId(Number(e.target.value))}>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>}
      <div className="grid-2">
        <label className="field"><span>Arrivée</span><input className="input" name="from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>Départ</span><input className="input" name="to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /><span className="field-hint">Vide : encore présent.</span></label>
      </div>
      <label className="field"><span>Motif de la correction</span><input className="input" value={note} maxLength={200} placeholder="Oubli, erreur…" onChange={(e) => setNote(e.target.value)} /></label>
      {alert}
    </Modal>
  );
}

function LeaveForm({ employees, onClose, onSaved }: { employees: Employee[]; onClose: () => void; onSaved: (text: string) => void }) {
  const [f, setF] = useState({ employeeId: employees[0]?.id ?? 0, kind: 'conge' as LeaveKind, fromDay: todayStr(), toDay: todayStr(), note: '' });
  const { busy, alert, setError, run } = useSave();
  const save = () => {
    if (!f.fromDay || !f.toDay) return setError('Indiquez les deux dates.');
    void run(async () => { await call('POST', '/hr/leaves', f); onSaved(`${LEAVE_LABELS[f.kind]} enregistré.`); });
  };
  return (
    <Modal title="Ajouter un congé ou une absence" onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={save}><Icon name="check" size={18} />Enregistrer</button></>}>
      <div className="grid-2">
        <label className="field"><span>Employé</span><select className="select" value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: Number(e.target.value) })}>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
        <label className="field"><span>Type</span><select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as LeaveKind })}>{LEAVE_KINDS.map((k) => <option key={k} value={k}>{LEAVE_LABELS[k]}</option>)}</select></label>
        <label className="field"><span>Du</span><input className="input" type="date" value={f.fromDay} onChange={(e) => setF({ ...f, fromDay: e.target.value, toDay: f.toDay < e.target.value ? e.target.value : f.toDay })} /></label>
        <label className="field"><span>Au (inclus)</span><input className="input" type="date" min={f.fromDay} value={f.toDay} onChange={(e) => setF({ ...f, toDay: e.target.value })} /></label>
      </div>
      <label className="field"><span>Note</span><input className="input" value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      {alert}
    </Modal>
  );
}
