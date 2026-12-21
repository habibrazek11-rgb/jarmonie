import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatAmount, type CashMovementKind, type CashReport, type CashSession, type ShopSettings } from '@jarmonie/shared';
import { useSession, useSync } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { cashDoc } from '../lib/exports';
import { Modal } from '../components/Modal';
import { MoneyInput } from '../components/MoneyInput';
import { JAR_URL, LOGOTYPE_URL } from '../components/Brand';
import { call, errorMessage } from '../lib/api';
import { TICKET_CSS, cashReportBody } from '../lib/ticket';

const dt = (iso: string) =>
  new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const hm = (iso: string) => new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** Coupures et pièces du dinar tunisien, en millimes. */
const DENOMINATIONS: { value: number; label: string; coin: boolean }[] = [
  { value: 50_000, label: '50 DT', coin: false }, { value: 20_000, label: '20 DT', coin: false },
  { value: 10_000, label: '10 DT', coin: false }, { value: 5_000, label: '5 DT', coin: false },
  { value: 5_000, label: '5 DT', coin: true }, { value: 2_000, label: '2 DT', coin: true }, { value: 1_000, label: '1 DT', coin: true },
  { value: 500, label: '500 mil.', coin: true }, { value: 200, label: '200 mil.', coin: true }, { value: 100, label: '100 mil.', coin: true },
  { value: 50, label: '50 mil.', coin: true }, { value: 20, label: '20 mil.', coin: true }, { value: 10, label: '10 mil.', coin: true },
];

export function CashScreen() {
  const s = useSession();
  const toast = useToast();
  const [report, setReport] = useState<CashReport | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [modal, setModal] = useState<{ kind: 'move'; move: CashMovementKind } | { kind: 'close' } | { kind: 'report'; report: CashReport } | null>(null);
  const [history, setHistory] = useState<CashSession[] | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await call<{ session: CashSession | null; report: CashReport | null }>('GET', '/cash/current');
      setReport(r.report);
      void s.reloadCash();
    } catch (e) {
      setError(errorMessage(e));
    }
    if (s.can('cash.manage')) {
      call<{ sessions: CashSession[] }>('GET', '/cash/sessions?limit=20').then((r) => setHistory(r.sessions)).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { void load(); }, [load]);
  useSync(load);

  const openReport = async (id: number) => {
    try {
      setModal({ kind: 'report', report: (await call<{ report: CashReport }>('GET', `/cash/sessions/${id}`)).report });
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const session = report?.session;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Gestion de caisse</div>
          <h1>Caisse</h1>
          <div className="sub">Fond de caisse, entrées et sorties d’espèces, clôture et rapport Z</div>
        </div>
        <div className="actions">
          <DownloadButton build={cashDoc} />
          {session && <>
            <button className="btn" onClick={() => setModal({ kind: 'move', move: 'entree' })}><Icon name="arrowDown" size={18} />Entrée d’espèces</button>
            <button className="btn" onClick={() => setModal({ kind: 'move', move: 'sortie' })}><Icon name="arrowUp" size={18} />Sortie d’espèces</button>
            <button className="btn" onClick={() => setModal({ kind: 'report', report: report! })}><Icon name="eye" size={18} />Rapport X</button>
            <button className="btn btn-primary" onClick={() => setModal({ kind: 'close' })}><Icon name="lock" size={18} />Clôturer la caisse</button>
          </>}
        </div>
      </div>
      <div className="page-body">
        {error && <div className="notice danger" role="alert" style={{ marginBottom: 12 }}><Icon name="alert" />{error}<button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void load()}>Réessayer</button></div>}
        {report === undefined && !error && <div className="empty"><div className="spinner" />Chargement de la caisse…</div>}
        {report === null && <OpenTill onOpened={() => { void load(); }} />}
        {report && session && <OpenView report={report} />}
        {history && history.length > 0 && <SessionsHistory sessions={history} onOpen={(id) => void openReport(id)} />}
      </div>

      {modal?.kind === 'move' && session && (
        <MovementModal kind={modal.move} session={session} onClose={() => setModal(null)} onSaved={() => { setModal(null); void load(); }} />
      )}
      {modal?.kind === 'close' && session && (
        <CloseModal session={session} onClose={() => setModal(null)}
          onClosed={(r) => { setModal({ kind: 'report', report: r }); setReport(null); void s.reloadCash(); void load(); }} />
      )}
      {modal?.kind === 'report' && <ReportModal report={modal.report} shop={s.settings} onClose={() => setModal(null)} />}
    </div>
  );
}

function OpenTill({ onOpened }: { onOpened: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async () => {
    if (amount === null) return setError('Saisissez le fond de caisse (0 si le tiroir est vide).');
    setBusy(true);
    setError('');
    try {
      await call('POST', '/cash/open', { openingFloat: amount });
      toast('success', `Caisse ouverte avec un fond de ${formatAmount(amount)} TND.`);
      onOpened();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card till-open-card">
      <img src={JAR_URL} alt="" className="jar" />
      <div className="eyebrow" style={{ justifyContent: 'center' }}>Début de journée</div>
      <h2>La caisse est fermée</h2>
      <p className="muted" style={{ marginTop: 0 }}>Comptez les espèces présentes dans le tiroir et saisissez le fond de caisse pour commencer à encaisser.</p>
      <div className="stack" style={{ textAlign: 'left' }}>
        <label className="field">
          <span>Fond de caisse (TND)</span>
          <div className="cash-wrap">
            <MoneyInput value={amount} onChange={setAmount} className="cash-input" aria-label="Fond de caisse" data-autofocus onEnter={() => void open()} />
            <span className="suffix">TND</span>
          </div>
        </label>
        <div className="quick-cash" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          {[0, 50_000, 100_000, 200_000].map((v) => <button key={v} className="btn" onClick={() => setAmount(v)}>{formatAmount(v)}</button>)}
        </div>
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy} onClick={() => void open()}>
          <Icon name="unlock" />{busy ? 'Ouverture…' : 'Ouvrir la caisse'}
        </button>
      </div>
    </section>
  );
}

function OpenView({ report }: { report: CashReport }) {
  const c = report.session;
  const parts = [
    { label: 'Fond', value: c.openingFloat, color: 'var(--jm-gold)' },
    { label: 'Ventes espèces', value: c.cashSales, color: 'var(--jm-olive)' },
    { label: 'Entrées', value: c.cashIn, color: 'var(--cat-sage)' },
  ];
  const sum = parts.reduce((n, p) => n + p.value, 0);
  return (
    <>
      <section className="till-hero" aria-label="Situation de la caisse">
        <div className="left">
          <div className="k">Espèces attendues dans le tiroir</div>
          <div className="v money">{formatAmount(c.expectedCash)}<small>TND</small></div>
          <div className="meta">Ouverte le {dt(c.openedAt)} par {c.openedBy} · session n° {c.id}</div>
        </div>
        <div className="right">
          <div><div className="k"><Icon name="coins" size={14} />Fond de caisse</div><div className="v money">{formatAmount(c.openingFloat)}</div></div>
          <div><div className="k"><Icon name="receipt" size={14} />Ventes</div><div className="v"><span className="money">{formatAmount(c.salesTotal)}</span> <span className="muted num" style={{ fontSize: '.85rem' }}>({c.salesCount})</span></div></div>
          <div><div className="k"><Icon name="cash" size={14} />Espèces</div><div className="v money">{formatAmount(c.cashSales)}</div></div>
          <div><div className="k"><Icon name="card" size={14} />Carte</div><div className="v money">{formatAmount(c.cardSales)}</div></div>
          <div><div className="k"><Icon name="arrowDown" size={14} />Entrées</div><div className="v money">+{formatAmount(c.cashIn)}</div></div>
          <div><div className="k"><Icon name="arrowUp" size={14} />Sorties</div><div className="v money">−{formatAmount(c.cashOut)}</div></div>
          {c.refundsCount > 0 && <div style={{ gridColumn: '1 / -1' }}><div className="k"><Icon name="undo" size={14} />Retours ({c.refundsCount})</div><div className="v money">−{formatAmount(c.cashRefunds + c.cardRefunds)} <span className="muted" style={{ fontSize: '.85rem' }}>dont espèces {formatAmount(c.cashRefunds)}</span></div></div>}
          <div style={{ gridColumn: '1 / -1' }}>
            <div className="flow" role="img" aria-label={`Composition des espèces : ${parts.map((p) => `${p.label} ${formatAmount(p.value)}`).join(', ')}`}>
              {sum > 0 && parts.filter((p) => p.value > 0).map((p) => <span key={p.label} style={{ flex: p.value, background: p.color }} title={`${p.label} : ${formatAmount(p.value)} TND`} />)}
            </div>
            <div className="legend" style={{ marginTop: 6 }}>
              {parts.map((p) => <span key={p.label}><i style={{ background: p.color }} />{p.label}</span>)}
              {c.cashOut > 0 && <span>− sorties {formatAmount(c.cashOut)}</span>}
              {c.cashRefunds > 0 && <span>− retours {formatAmount(c.cashRefunds)}</span>}
            </div>
          </div>
        </div>
      </section>
      <div className="rev-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <section className="card card-pad">
          <div className="section-title"><Icon name="coins" /><h2>Mouvements d’espèces</h2></div>
          {report.movements.length === 0 ? (
            <div className="empty" style={{ padding: 20 }}>Aucune entrée ni sortie pour cette session.</div>
          ) : (
            <ul className="timeline">
              {report.movements.map((m) => (
                <li key={m.id}>
                  <span className={`ico ${m.kind === 'entree' ? 'in' : 'out'}`}><Icon name={m.kind === 'entree' ? 'arrowDown' : 'arrowUp'} size={18} /></span>
                  <div><div className="cell-title">{m.reason}</div><div className="cell-sub">{hm(m.createdAt)} · {m.userName}</div></div>
                  <strong className="money">{m.kind === 'entree' ? '+' : '−'}{formatAmount(m.amount)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card card-pad">
          <div className="section-title"><Icon name="trendUp" /><h2>Meilleures ventes de la session</h2></div>
          {report.topProducts.length === 0 ? (
            <div className="empty" style={{ padding: 20 }}>Aucune vente pour le moment.</div>
          ) : (
            report.topProducts.slice(0, 6).map((p, i) => (
              <div key={`${p.name}-${p.variant}`} className="hbar" style={{ gridTemplateColumns: '24px 1fr auto' }}>
                <span className={`rank${i === 0 ? ' top' : ''}`}>{i + 1}</span>
                <div className="name"><span>{p.name}{p.variant ? ` · ${p.variant}` : ''}</span><span className="muted num" style={{ fontWeight: 500 }}>× {p.quantity}</span></div>
                <span className="val money">{formatAmount(p.total)}</span>
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}

function SessionsHistory({ sessions, onOpen }: { sessions: CashSession[]; onOpen: (id: number) => void }) {
  return (
    <section style={{ marginTop: 18 }}>
      <div className="section-title"><Icon name="historique" /><h2>Sessions de caisse récentes</h2></div>
      <table className="table">
        <thead><tr><th>N°</th><th>Ouverture</th><th>Clôture</th><th className="right">Ventes</th><th className="right">Attendu</th><th className="right">Compté</th><th className="right">Écart</th></tr></thead>
        <tbody>
          {sessions.map((x) => (
            <tr key={x.id} className="clickable" tabIndex={0} onClick={() => onOpen(x.id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(x.id); }}>
              <td className="num cell-title">{x.id}</td>
              <td><div>{dt(x.openedAt)}</div><div className="cell-sub">{x.openedBy}</div></td>
              <td>{x.closedAt ? <><div>{dt(x.closedAt)}</div><div className="cell-sub">{x.closedBy}</div></> : <span className="till-pill"><span className="dot" />En cours</span>}</td>
              <td className="right money">{formatAmount(x.salesTotal)}</td>
              <td className="right money">{formatAmount(x.expectedCash)}</td>
              <td className="right money">{x.countedCash === null ? '—' : formatAmount(x.countedCash)}</td>
              <td className="right"><DiffBadge diff={x.difference} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function DiffBadge({ diff }: { diff: number | null }) {
  if (diff === null) return <span className="muted">—</span>;
  if (diff === 0) return <span className="badge ok"><Icon name="check" size={12} />Juste</span>;
  return diff < 0
    ? <span className="badge out"><Icon name="alert" size={12} />−{formatAmount(-diff)}</span>
    : <span className="badge low"><Icon name="info" size={12} />+{formatAmount(diff)}</span>;
}

const REASONS: Record<CashMovementKind, string[]> = {
  entree: ['Appoint de monnaie', 'Apport du gérant', 'Remboursement'],
  sortie: ['Dépôt en banque', 'Achat fournitures', 'Paiement fournisseur', 'Avance sur salaire'],
};

function MovementModal({ kind, session, onClose, onSaved }: { kind: CashMovementKind; session: CashSession; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tooMuch = kind === 'sortie' && amount !== null && amount > session.expectedCash;
  const save = async () => {
    if (!amount || amount <= 0) return setError('Saisissez un montant supérieur à 0.');
    if (!reason.trim()) return setError('Indiquez le motif du mouvement.');
    setBusy(true);
    setError('');
    try {
      await call('POST', '/cash/movements', { kind, amount, reason: reason.trim() });
      toast('success', `${kind === 'entree' ? 'Entrée' : 'Sortie'} de ${formatAmount(amount)} TND enregistrée.`);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={kind === 'entree' ? 'Entrée d’espèces' : 'Sortie d’espèces'} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose} disabled={busy}>Annuler</button>
        <button className="btn btn-primary" disabled={busy || tooMuch} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button></>}>
      <label className="field">
        <span>Montant (TND)</span>
        <div className="cash-wrap">
          <MoneyInput value={amount} onChange={setAmount} className="cash-input" aria-label="Montant" data-autofocus onEnter={() => void save()} />
          <span className="suffix">TND</span>
        </div>
        {kind === 'sortie' && <span className={tooMuch ? 'field-error' : 'field-hint'}>Espèces attendues dans le tiroir : {formatAmount(session.expectedCash)} TND</span>}
      </label>
      <label className="field">
        <span>Motif</span>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      </label>
      <div className="quick-reasons" role="group" aria-label="Motifs fréquents">
        {REASONS[kind].map((r) => <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}
      </div>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

function CloseModal({ session, onClose, onClosed }: { session: CashSession; onClose: () => void; onClosed: (r: CashReport) => void }) {
  const [mode, setMode] = useState<'detail' | 'total'>('detail');
  const [counts, setCounts] = useState<number[]>(() => DENOMINATIONS.map(() => 0));
  const [direct, setDirect] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fromDetail = useMemo(() => counts.reduce((n, q, i) => n + q * DENOMINATIONS[i]!.value, 0), [counts]);
  const counted = mode === 'detail' ? fromDetail : direct;
  const diff = counted === null ? null : counted - session.expectedCash;

  const close = async () => {
    if (counted === null) return setError('Saisissez le montant compté.');
    setBusy(true);
    setError('');
    try {
      const r = await call<{ report: CashReport }>('POST', '/cash/close', { sessionId: session.id, countedCash: counted, note: note.trim() || null });
      onClosed(r.report);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={`Clôture de la caisse — session n° ${session.id}`} wide onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose} disabled={busy}>Annuler</button>
        <button className="btn btn-primary btn-lg" disabled={busy || counted === null} onClick={() => void close()}>
          <Icon name="lock" />{busy ? 'Clôture…' : 'Clôturer et éditer le rapport Z'}</button></>}>
      <div className="spread">
        <div className="seg" role="group" aria-label="Mode de comptage">
          <button aria-pressed={mode === 'detail'} onClick={() => setMode('detail')}><Icon name="coins" size={16} />Comptage détaillé</button>
          <button aria-pressed={mode === 'total'} onClick={() => setMode('total')}><Icon name="cash" size={16} />Montant total</button>
        </div>
        <span className="muted">{session.salesCount} vente{session.salesCount > 1 ? 's' : ''} · {formatAmount(session.salesTotal)} TND</span>
      </div>
      {mode === 'detail' ? (
        <div className="denoms">
          {DENOMINATIONS.map((d, i) => (
            <label key={`${d.label}-${d.coin}`} className="denom">
              <span className="label"><span className={`chipv${d.coin ? ' coin' : ''}`}>{d.coin ? 'pièce' : 'billet'}</span>{d.label}</span>
              <input className="input num" inputMode="numeric" value={counts[i] || ''} placeholder="0" aria-label={`Nombre de ${d.coin ? 'pièces' : 'billets'} de ${d.label}`}
                data-autofocus={i === 0 || undefined}
                onFocus={(e) => e.target.select()}
                onChange={(e) => { const q = Math.min(9999, parseInt(e.target.value.replace(/\D/g, '') || '0', 10)); setCounts((c) => c.map((x, j) => (j === i ? q : x))); }} />
              <span className="sub money">{counts[i] ? formatAmount(counts[i]! * d.value) : ''}</span>
            </label>
          ))}
        </div>
      ) : (
        <label className="field">
          <span>Espèces comptées (TND)</span>
          <div className="cash-wrap">
            <MoneyInput value={direct} onChange={setDirect} className="cash-input" aria-label="Espèces comptées" data-autofocus />
            <span className="suffix">TND</span>
          </div>
        </label>
      )}
      <div className="recon" aria-live="polite">
        <div className="card"><div className="k">Attendu</div><div className="v money">{formatAmount(session.expectedCash)}</div></div>
        <div className="card"><div className="k">Compté</div><div className="v money">{counted === null ? '—' : formatAmount(counted)}</div></div>
        <div className={`card ${diff === null ? '' : diff === 0 ? 'ok' : diff < 0 ? 'short' : 'over'}`}>
          <div className="k">Écart</div>
          <div className="v money">{diff === null ? '—' : diff === 0 ? 'Juste' : `${diff > 0 ? '+' : '−'}${formatAmount(Math.abs(diff))}`}</div>
        </div>
      </div>
      {diff !== null && diff !== 0 && (
        <label className="field"><span>Explication de l’écart (facultatif)</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Ex. : erreur de rendu de monnaie" />
        </label>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

function ReportModal({ report, shop, onClose }: { report: CashReport; shop: ShopSettings; onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [printing, setPrinting] = useState(false);
  const closed = report.session.status === 'cloturee';
  const print = async () => {
    setPrinting(true);
    const r = await window.jarmonie.printer.printCashReport(report, shop);
    setPrinting(false);
    if (r.ok) toast('success', 'Rapport envoyé à l’imprimante.');
    else toast(r.error === 'Impression annulée.' ? 'info' : 'error', r.error ?? 'Impression impossible.');
  };
  return (
    <Modal title={closed ? `Rapport Z — session n° ${report.session.id}` : `Rapport X — session n° ${report.session.id}`} wide onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Fermer</button>
        <button className="btn btn-primary" disabled={printing} onClick={() => void print()}><Icon name="printer" size={18} />{printing ? 'Impression…' : 'Imprimer'}</button></>}>
      <div className="receipt-layout">
        <div className="stack">
          {closed && (
            <div className={`notice ${report.session.difference === 0 ? 'success' : report.session.difference! < 0 ? 'danger' : 'warning'}`}>
              <Icon name={report.session.difference === 0 ? 'check' : 'alert'} />
              <div><strong>Caisse clôturée</strong>
                {report.session.difference === 0 ? 'Le montant compté correspond exactement aux espèces attendues.'
                  : `Écart de ${report.session.difference! > 0 ? '+' : '−'}${formatAmount(Math.abs(report.session.difference!))} TND entre le compté et l’attendu.`}
              </div>
            </div>
          )}
          <div className="recon">
            <div className="card"><div className="k">Ventes</div><div className="v money">{formatAmount(report.session.salesTotal)}</div></div>
            <div className="card"><div className="k">Espèces</div><div className="v money">{formatAmount(report.session.cashSales)}</div></div>
            <div className="card"><div className="k">Carte</div><div className="v money">{formatAmount(report.session.cardSales)}</div></div>
          </div>
          {report.byCashier.length > 0 && (
            <table className="table">
              <thead><tr><th>Caissier</th><th className="right">Ventes</th><th className="right">Total TND</th></tr></thead>
              <tbody>{report.byCashier.map((c) => <tr key={c.name}><td>{c.name}</td><td className="right num">{c.count}</td><td className="right money">{formatAmount(c.total)}</td></tr>)}</tbody>
            </table>
          )}
        </div>
        <div className="ticket-preview" aria-label="Aperçu du rapport">
          <style>{TICKET_CSS}</style>
          <div dangerouslySetInnerHTML={{ __html: cashReportBody(report, shop, { logoSrc: s.config.printLogo ? LOGOTYPE_URL : undefined }) }} />
        </div>
      </div>
    </Modal>
  );
}
