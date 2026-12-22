import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatAmount, type RevenueReport } from '@jarmonie/shared';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { revenueDoc } from '../lib/exports';
import { useSync } from '../session';
import { call, errorMessage } from '../lib/api';

const TZ = 'Africa/Tunis';
const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const dayLabel = (iso: string, long = false) =>
  new Intl.DateTimeFormat('fr-FR', long ? { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
/** Montant compact pour les axes : 12,5 k. */
const compact = (m: number) => {
  const tnd = m / 1000;
  return tnd >= 1000 ? `${(tnd / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} k` : tnd.toLocaleString('fr-FR', { maximumFractionDigits: 0 });
};

type Preset = 'jour' | '7j' | '30j' | 'mois' | '12m';
const PRESETS: { id: Preset; label: string }[] = [
  { id: 'jour', label: 'Aujourd’hui' }, { id: '7j', label: '7 jours' }, { id: '30j', label: '30 jours' }, { id: 'mois', label: 'Ce mois' }, { id: '12m', label: '12 mois' },
];
function presetRange(p: Preset): [string, string] {
  const t = isoToday();
  switch (p) {
    case 'jour': return [t, t];
    case '7j': return [shift(t, -6), t];
    case '30j': return [shift(t, -29), t];
    case 'mois': return [`${t.slice(0, 8)}01`, t];
    case '12m': return [shift(t, -364), t];
  }
}

export function RevenueScreen() {
  const [preset, setPreset] = useState<Preset | null>('7j');
  const [[from, to], setRange] = useState<[string, string]>(presetRange('7j'));
  const [report, setReport] = useState<RevenueReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setReport((await call<{ report: RevenueReport }>('GET', `/reports/revenue?from=${from}&to=${to}`)).report);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);
  useSync(load);

  const r = report;
  const delta = r && r.previous.total > 0 ? Math.round(((r.summary.total - r.previous.total) / r.previous.total) * 1000) / 10 : null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Pilotage</div>
          <h1>Revenus</h1>
          <div className="sub">{from === to ? dayLabel(from, true) : `Du ${dayLabel(from, true)} au ${dayLabel(to, true)}`}</div>
        </div>
        <div className="actions">
          <div className="presets" role="group" aria-label="Période">
            {PRESETS.map((p) => (
              <button key={p.id} className="chip" aria-pressed={preset === p.id} onClick={() => { setPreset(p.id); setRange(presetRange(p.id)); }}>{p.label}</button>
            ))}
          </div>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}><span>Du</span>
            <input type="date" className="input" value={from} max={to} onChange={(e) => { if (e.target.value) { setPreset(null); setRange([e.target.value, to]); } }} /></label>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}><span>au</span>
            <input type="date" className="input" value={to} min={from} max={isoToday()} onChange={(e) => { if (e.target.value) { setPreset(null); setRange([from, e.target.value]); } }} /></label>
          <DownloadButton disabled={!report || loading} build={() => revenueDoc(report!)} />
        </div>
      </div>
      <div className="page-body" aria-busy={loading}>
        {error && <div className="notice danger" role="alert" style={{ marginBottom: 12 }}><Icon name="alert" />{error}<button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void load()}>Réessayer</button></div>}
        {!r && loading && <div className="empty"><div className="spinner" />Calcul des revenus…</div>}
        {r && (
          <>
            <div className="stats" style={{ gridTemplateColumns: '1.4fr repeat(4, 1fr)' }}>
              <div className="card stat hero">
                <div className="k">Chiffre d’affaires TTC</div>
                <div className="v money">{formatAmount(r.summary.total)}<small>TND</small></div>
                <div className="delta">
                  {delta === null ? 'Pas de comparaison possible'
                    : <><Icon name={delta >= 0 ? 'trendUp' : 'trendDown'} size={14} />{delta >= 0 ? '+' : ''}{delta.toLocaleString('fr-FR')} % vs période précédente</>}
                </div>
                {r.summary.refundsCount > 0 && <div className="delta money">{r.summary.refundsCount} retour{r.summary.refundsCount > 1 ? 's' : ''} −{formatAmount(r.summary.refunds)} · net {formatAmount(r.summary.total - r.summary.refunds)}</div>}
              </div>
              <div className="card stat"><div className="k"><Icon name="receipt" size={14} />Ventes</div><div className="v num">{r.summary.count}</div>
                <div className="delta muted">{r.previous.count} la période précédente</div></div>
              <div className="card stat"><div className="k"><Icon name="caisse" size={14} />Panier moyen</div><div className="v money">{formatAmount(r.summary.averageBasket)}</div>
                <div className="delta muted">{r.summary.items} article{r.summary.items > 1 ? 's' : ''} vendus</div></div>
              <div className="card stat gold"><div className="k"><Icon name="percent" size={14} />Remises</div><div className="v money">{formatAmount(r.summary.discounts)}</div>
                <div className="delta muted">{r.summary.total + r.summary.discounts > 0 ? `${(Math.round((r.summary.discounts / (r.summary.total + r.summary.discounts)) * 1000) / 10).toLocaleString('fr-FR')} % du brut` : '—'}</div></div>
              <div className="card stat"><div className="k"><Icon name="coins" size={14} />Mouvements de caisse</div>
                <div className="v money" style={{ fontSize: '1.1rem' }}>+{formatAmount(r.cashMovements.in)} / −{formatAmount(r.cashMovements.out)}</div>
                <div className="delta muted">entrées / sorties d’espèces</div></div>
            </div>

            <div className="rev-grid">
              <section className="card chart-card">
                <h2>{r.daily.length > 1 ? 'Chiffre d’affaires par jour' : 'Chiffre d’affaires par heure'}</h2>
                <div className="chart-sub">TND · survolez une barre pour le détail{r.daily.length > 1 ? ' · jour record en doré' : ''}</div>
                {r.daily.length > 1
                  ? <BarChart data={r.daily.map((d) => ({ key: d.day, label: dayLabel(d.day), value: d.total, detail: `${d.count} vente${d.count > 1 ? 's' : ''} · espèces ${formatAmount(d.cash)} · carte ${formatAmount(d.card)}`, title: dayLabel(d.day, true) }))} />
                  : <HourChart report={r} />}
                <details style={{ marginTop: 8 }}>
                  <summary className="muted" style={{ cursor: 'pointer', fontSize: '.85rem' }}>Afficher en tableau</summary>
                  <table className="table" style={{ marginTop: 8 }}>
                    <thead><tr><th>Jour</th><th className="right">Ventes</th><th className="right">Espèces</th><th className="right">Carte</th><th className="right">Total TND</th></tr></thead>
                    <tbody>{r.daily.map((d) => <tr key={d.day}><td>{dayLabel(d.day, true)}</td><td className="right num">{d.count}</td><td className="right money">{formatAmount(d.cash)}</td><td className="right money">{formatAmount(d.card)}</td><td className="right money">{formatAmount(d.total)}</td></tr>)}</tbody>
                  </table>
                </details>
              </section>
              <section className="card chart-card">
                <h2>Moyens de paiement</h2>
                <div className="chart-sub">Part du chiffre d’affaires</div>
                <PaymentSplit cash={r.summary.cash} card={r.summary.card} />
                {r.daily.length > 1 && (<>
                  <h2 style={{ marginTop: 22 }}>Affluence par heure</h2>
                  <div className="chart-sub">Chiffre d’affaires cumulé par heure</div>
                  <HourChart report={r} small />
                </>)}
              </section>
            </div>

            <div className="rev-grid" style={{ gridTemplateColumns: '1fr 1fr 0.8fr' }}>
              <section className="card chart-card">
                <h2>Par matière première</h2>
                <div className="chart-sub">Chiffre d’affaires et quantités</div>
                {r.byCategory.length === 0 ? <div className="empty" style={{ padding: 16 }}>Aucune vente.</div>
                  : r.byCategory.map((c) => (
                    <div key={c.name} className="hbar" data-cat={c.color ?? undefined}>
                      <div className="name"><span className="cat-dot" /><span>{c.name}</span></div>
                      <div className="track"><div className="fill" style={{ width: `${(c.total / r.byCategory[0]!.total) * 100}%` }} /></div>
                      <div className="val"><span className="money">{formatAmount(c.total)}</span> <span className="muted num" style={{ fontWeight: 500 }}>· {c.quantity}</span></div>
                    </div>
                  ))}
              </section>
              <section className="card chart-card">
                <h2>Meilleures ventes</h2>
                <div className="chart-sub">Top 10 des produits</div>
                {r.topProducts.length === 0 ? <div className="empty" style={{ padding: 16 }}>Aucune vente.</div>
                  : r.topProducts.map((p, i) => (
                    <div key={`${p.name}-${p.variant}`} className="hbar" style={{ gridTemplateColumns: '24px 1fr auto' }}>
                      <span className={`rank${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                      <div className="name"><span>{p.name}{p.variant ? ` · ${p.variant}` : ''}</span><span className="muted num" style={{ fontWeight: 500 }}>× {p.quantity}</span></div>
                      <span className="val money">{formatAmount(p.total)}</span>
                    </div>
                  ))}
              </section>
              <section className="card chart-card">
                <h2>Par caissier</h2>
                <div className="chart-sub">Ventes encaissées</div>
                {r.byCashier.length === 0 ? <div className="empty" style={{ padding: 16 }}>Aucune vente.</div>
                  : r.byCashier.map((c) => (
                    <div key={c.name} className="session-row" style={{ gridTemplateColumns: '40px 1fr auto' }}>
                      <span className="avatar">{c.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span>
                      <div><div className="cell-title">{c.name}</div><div className="cell-sub">{c.count} vente{c.count > 1 ? 's' : ''}</div></div>
                      <strong className="money">{formatAmount(c.total)}</strong>
                    </div>
                  ))}
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface Datum { key: string; label: string; value: number; title: string; detail: string }

/** Histogramme une série (olive), valeur record en doré, infobulle au survol et au clavier. */
function BarChart({ data, height = 220 }: { data: Datum[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  // Largeur réelle du conteneur : le texte des axes garde sa taille quel que soit l'écran.
  const ref = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pad = { l: 40, r: 8, t: 18, b: 24 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = useMemo(() => {
    const raw = max / 4;
    const p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
    return { step, top: step * 4 };
  }, [max]);
  const iw = W - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const slot = iw / data.length;
  const bw = Math.max(2, Math.min(36, slot - 2)); // 2 px d'espace entre barres
  const peak = data.reduce((best, d, i) => (d.value > (data[best]?.value ?? -1) ? i : best), 0);
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 56))));
  const y = (v: number) => pad.t + ih - (v / nice.top) * ih;
  const h = hover !== null ? data[hover] : null;

  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Histogramme : ${data.map((d) => `${d.title} ${formatAmount(d.value)} TND`).join(' ; ')}`}>
        <g className="grid">
          {[0, 1, 2, 3, 4].map((i) => <line key={i} x1={pad.l} x2={W - pad.r} y1={y(nice.step * i)} y2={y(nice.step * i)} />)}
        </g>
        <g className="axis">
          {[0, 1, 2, 3, 4].map((i) => <text key={i} x={pad.l - 6} y={y(nice.step * i) + 4} textAnchor="end">{compact(nice.step * i)}</text>)}
          {data.map((d, i) => (i % every === 0 ? <text key={d.key} x={pad.l + slot * i + slot / 2} y={height - 6} textAnchor="middle">{d.label}</text> : null))}
        </g>
        {data.map((d, i) => {
          const x = pad.l + slot * i + (slot - bw) / 2;
          const bh = Math.max(d.value > 0 ? 2 : 0, pad.t + ih - y(d.value));
          const r = Math.min(4, bw / 2, bh);
          // Barre ancrée à la base, extrémité de données arrondie (4 px).
          const path = bh > 0 ? `M${x},${pad.t + ih} V${pad.t + ih - bh + r} Q${x},${pad.t + ih - bh} ${x + r},${pad.t + ih - bh} H${x + bw - r} Q${x + bw},${pad.t + ih - bh} ${x + bw},${pad.t + ih - bh + r} V${pad.t + ih} Z` : '';
          return (
            <g key={d.key}>
              <rect className="hit" x={pad.l + slot * i} y={pad.t} width={slot} height={ih} onMouseEnter={() => setHover(i)}
                tabIndex={0} onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${d.title} : ${formatAmount(d.value)} TND`} />
              {path && <path d={path} className={`bar${i === peak && d.value > 0 && data.length > 1 ? ' peak' : ''}${hover === i ? ' hover' : ''}`} pointerEvents="none" />}
            </g>
          );
        })}
        {data[peak]!.value > 0 && data.length > 1 && (
          <text className="label" x={pad.l + slot * peak + slot / 2} y={y(data[peak]!.value) - 6} textAnchor="middle">{formatAmount(data[peak]!.value)}</text>
        )}
      </svg>
      {h && hover !== null && (
        <div className="chart-tip" style={{ left: `${((pad.l + slot * hover + slot / 2) / W) * 100}%`, top: `${(y(h.value) / height) * 100}%` }}>
          <strong className="money">{formatAmount(h.value)} TND</strong>{h.title}<br />{h.detail}
        </div>
      )}
    </div>
  );
}

function HourChart({ report, small }: { report: RevenueReport; small?: boolean }) {
  if (!report.hourly.length) return <div className="empty" style={{ padding: 16 }}>Aucune vente sur la période.</div>;
  const lo = Math.min(8, ...report.hourly.map((h) => h.hour));
  const hi = Math.max(20, ...report.hourly.map((h) => h.hour));
  const byHour = new Map(report.hourly.map((h) => [h.hour, h]));
  const data: Datum[] = [];
  for (let hr = lo; hr <= hi; hr++) {
    const h = byHour.get(hr);
    data.push({ key: String(hr), label: `${hr}h`, value: h?.total ?? 0, title: `De ${hr} h à ${hr + 1} h`, detail: `${h?.count ?? 0} vente${(h?.count ?? 0) > 1 ? 's' : ''}` });
  }
  return <BarChart data={data} height={small ? 150 : 220} />;
}

function PaymentSplit({ cash, card }: { cash: number; card: number }) {
  const total = cash + card;
  const pct = (v: number) => (total ? Math.round((v / total) * 1000) / 10 : 0);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="split-bar" role="img" aria-label={`Espèces ${pct(cash)} %, carte ${pct(card)} %`}>
        {total === 0 ? <span style={{ flex: 1, background: 'var(--jm-line)' }} /> : <>
          {cash > 0 && <span style={{ flex: cash, background: 'var(--jm-olive)' }} />}
          {card > 0 && <span style={{ flex: card, background: 'var(--jm-gold)' }} />}
        </>}
      </div>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div>
          <div className="legend"><span><i style={{ background: 'var(--jm-olive)' }} />Espèces</span></div>
          <div style={{ fontWeight: 800, fontSize: '1.15rem' }} className="money">{formatAmount(cash)}</div>
          <div className="muted num">{pct(cash).toLocaleString('fr-FR')} %</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="legend" style={{ justifyContent: 'flex-end' }}><span><i style={{ background: 'var(--jm-gold)' }} />Carte</span></div>
          <div style={{ fontWeight: 800, fontSize: '1.15rem' }} className="money">{formatAmount(card)}</div>
          <div className="muted num">{pct(card).toLocaleString('fr-FR')} %</div>
        </div>
      </div>
    </div>
  );
}
