import { useCallback, useEffect, useState } from 'react';
import { formatAmount, type PaymentMethod, type Sale } from '@jarmonie/shared';
import { useSession, useSync } from '../session';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { salesReport } from '../lib/exports';
import { TicketPreview } from '../components/TicketPreview';
import { call, errorMessage } from '../lib/api';
import { usePrint } from '../lib/usePrint';
import { ReturnModal } from './ReturnModal';

interface SaleRow { id: number; ticketNumber: string; createdAt: string; total: number; refunded: number; returned: boolean; paymentMethod: PaymentMethod; cashierName: string; items: number }
interface Summary { count: number; total: number; cash: number; card: number; refunded: number }

const todayTunis = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());
const time = (iso: string) => new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const PAGE = 50;

export function HistoryScreen() {
  const s = useSession();
  const { print, printing } = usePrint();
  const [from, setFrom] = useState(todayTunis());
  const [to, setTo] = useState(todayTunis());
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<SaleRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Sale | null>(null);
  const [returning, setReturning] = useState(false);

  const load = useCallback(async (append = false, beforeId?: number) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      if (q.trim()) params.set('q', q.trim());
      if (beforeId) params.set('beforeId', String(beforeId));
      const r = await call<{ sales: SaleRow[]; summary: Summary }>('GET', `/sales?${params}`);
      setRows((prev) => (append ? [...prev, ...r.sales] : r.sales));
      setSummary(r.summary);
      setMore(r.sales.length === PAGE);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [from, to, q]);

  useEffect(() => { void load(); }, [load]);
  // Liste déjà prolongée (« Afficher plus ») : elle n'est pas repliée sous les yeux de l'utilisateur.
  useSync(() => { if (rows.length <= PAGE) void load(); });

  const open = async (id: number) => {
    try {
      setSelected((await call<{ sale: Sale }>('GET', `/sales/${id}`)).sale);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">Ventes</div><h1>Historique des ventes</h1><div className="sub">{s.user.role === 'admin' ? 'Toutes les ventes : consultation et réimpression des tickets' : 'Vos ventes : consultation et réimpression de vos tickets'}</div></div>
        <div className="actions">
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}><span>Du</span><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}><span>au</span><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="search" style={{ width: 200 }}>
            <Icon name="search" className="lead" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° de ticket" aria-label="Rechercher un ticket" style={{ minHeight: 44, paddingRight: 12 }} />
          </div>
          <DownloadButton build={() => salesReport(from, to, q)} />
        </div>
      </div>
      <div className="split">
        <div className="page-body">
          {summary && (
            <div className="stats">
              <div className="card stat accent"><div className="k">Chiffre d’affaires</div><div className="v money">{formatAmount(summary.total)}</div>
                {summary.refunded > 0 && <div className="delta muted money">Retours −{formatAmount(summary.refunded)} · net {formatAmount(summary.total - summary.refunded)}</div>}</div>
              <div className="card stat"><div className="k"><Icon name="receipt" size={14} />Ventes</div><div className="v num">{summary.count}</div></div>
              <div className="card stat"><div className="k"><Icon name="cash" size={14} />Espèces</div><div className="v money">{formatAmount(summary.cash)}</div></div>
              <div className="card stat"><div className="k"><Icon name="card" size={14} />Carte</div><div className="v money">{formatAmount(summary.card)}</div></div>
            </div>
          )}
          {error && <div className="notice danger" role="alert" style={{ marginBottom: 12 }}><Icon name="alert" />{error}<button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void load()}>Réessayer</button></div>}
          <table className="table">
            <thead><tr><th>Ticket</th><th>Heure</th><th>Caissier</th><th>Paiement</th><th className="right">Articles</th><th className="right">Total TND</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="clickable" aria-selected={selected?.id === r.id} tabIndex={0}
                  onClick={() => void open(r.id)} onKeyDown={(e) => { if (e.key === 'Enter') void open(r.id); }}>
                  <td className="num cell-title">{r.ticketNumber}</td>
                  <td className="num">{from === to ? time(r.createdAt) : new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', dateStyle: 'short', timeStyle: 'short' }).format(new Date(r.createdAt))}</td>
                  <td>{r.cashierName}</td>
                  <td><span className={`badge ${r.paymentMethod === 'especes' ? 'ok' : 'info'}`}><Icon name={r.paymentMethod === 'especes' ? 'cash' : 'card'} size={12} />{r.paymentMethod === 'especes' ? 'Espèces' : 'Carte'}</span></td>
                  <td className="right num">{r.items}</td>
                  <td className="right money" style={{ fontWeight: 700 }}>{formatAmount(r.total)}{r.returned && <div><span className="badge low"><Icon name="undo" size={12} />−{formatAmount(r.refunded)}</span></div>}</td>
                </tr>
              ))}
              {!rows.length && !loading && <tr><td colSpan={6}><div className="empty"><Icon name="receipt" size={32} />Aucune vente sur cette période.</div></td></tr>}
            </tbody>
          </table>
          {more && <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}><button className="btn" disabled={loading} onClick={() => void load(true, rows.at(-1)?.id)}>Afficher plus</button></div>}
        </div>
        <aside className="panel-side" aria-label="Détail de la vente">
          {!selected ? (
            <div className="empty"><Icon name="receipt" size={36} /><strong>Sélectionnez une vente</strong>pour afficher le ticket et le réimprimer.</div>
          ) : (
            <div className="stack">
              <button className="btn btn-primary btn-lg btn-block" disabled={printing} onClick={() => void print(selected, true)}>
                <Icon name="printer" />{printing ? 'Impression…' : 'Réimprimer le ticket'}
              </button>
              {s.can('sale.refund') && selected.returnedValue < selected.subtotal && (
                <button className="btn btn-block" onClick={() => setReturning(true)}><Icon name="undo" size={18} />Enregistrer un retour</button>
              )}
              <TicketPreview sale={selected} shop={s.settings} reprint logo={s.config.printLogo} />
            </div>
          )}
        </aside>
      </div>
      {returning && selected && <ReturnModal sale={selected} onClose={() => setReturning(false)} onDone={(sale) => { setReturning(false); setSelected(sale); void load(); }} />}
    </div>
  );
}
