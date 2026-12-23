import { useEffect, useMemo, useRef, useState } from 'react';
import { categoryLevel, formatAmount, formatQty, itemsIn, stockLevel, type StockMovement } from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { stockReport } from '../lib/exports';
import { AdjustModal } from '../components/AdjustModal';
import type { StockFocus } from '../components/StockAlerts';
import { CategoryStockBadge, StockBadge } from '../components/StockBadge';
import { normalize } from '../lib/text';
import { call, errorMessage } from '../lib/api';
import { moveLabel } from '../lib/moves';
import { Pager } from '../components/Pager';
import { RefreshButton } from '../components/RefreshButton';
import { Thumb } from '../components/Photo';
import { StockProfile } from '../components/StockProfile';
import { familiesOf } from '../components/Families';

type Filter = 'tous' | 'bas' | 'rupture';
const PAGE_SIZE = 10;
const time = (iso: string) => new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));

/** focus : produit ou catégorie à afficher directement (ouvert depuis une alerte de stock). */
export function StockScreen({ focus }: { focus?: StockFocus }) {
  const s = useSession();
  const toast = useToast();
  const [q, setQ] = useState(focus && 'product' in focus ? focus.product.sku : '');
  const [view, setView] = useState<'produits' | 'categories'>(focus && 'category' in focus ? 'categories' : 'produits');
  const byCategory = view === 'categories';
  const [filter, setFilter] = useState<Filter>('tous');
  const [family, setFamily] = useState<string | null>(null);
  const families = useMemo(() => familiesOf(s.products, true), [s.products]);
  useEffect(() => { if (family && !families.some((f) => f.name === family)) setFamily(null); }, [families, family]);
  const [selectedId, setSelectedId] = useState<number | null>(!focus ? null : 'product' in focus ? focus.product.id : focus.category.id);
  const selected = byCategory ? null : s.products.find((p) => p.id === selectedId) ?? null; // toujours à jour après un mouvement
  const selectedCat = byCategory ? s.categories.find((c) => c.id === selectedId) ?? null : null;
  const movesOf = selected ? `&productId=${selected.id}` : selectedCat ? `&categoryId=${selectedCat.id}` : '';
  const [adjust, setAdjust] = useState<StockFocus | null>(null);
  const [moves, setMoves] = useState<StockMovement[] | null>(null);
  const canWrite = s.can('stock.write');
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [q, filter, family]);

  const levels = byCategory ? s.categories.filter((c) => c.stock !== null).map(categoryLevel)
    : s.products.filter((p) => p.active && p.trackStock).map((p) => stockLevel(p));
  const low = levels.filter((l) => l === 'bas').length;
  const out = levels.filter((l) => l === 'rupture').length;
  const catList = s.categories.filter((c) => (filter === 'tous' || categoryLevel(c) === filter) && normalize(c.name).includes(normalize(q.trim())));

  const list = useMemo(() => {
    const n = normalize(q.trim());
    return s.products.filter((p) => p.active).filter((p) => {
      if (filter === 'bas' && !(p.trackStock && stockLevel(p) === 'bas')) return false;
      if (filter === 'rupture' && !(p.trackStock && stockLevel(p) === 'rupture')) return false;
      if (family && p.family !== family) return false;
      return !n || normalize(`${p.name} ${p.variant ?? ''} ${p.family ?? ''} ${p.sku} ${p.barcode ?? ''}`).includes(n);
    });
  }, [s.products, q, filter, family]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const cur = Math.min(page, pages);

  const fetchMoves = async () =>
    (await call<{ movements: StockMovement[] }>('GET', `/stock/movements?limit=60${movesOf}`)).movements;
  const loadMoves = () => (setMoves(null), fetchMoves().then(setMoves).catch(() => setMoves([])));
  /** Quantités et mouvements ; en cas d'échec, l'affichage en cours est conservé. */
  const refresh = async () => {
    if (!await s.reloadCatalog()) return false;
    try {
      setMoves(await fetchMoves());
      return true;
    } catch (e) {
      toast('error', errorMessage(e));
      return false;
    }
  };

  useEffect(() => { void loadMoves(); }, [movesOf]);
  // Stock consommé (vente, autre poste) : les mouvements suivent les quantités, sans faire clignoter la liste.
  const seen = useRef([s.products, s.categories]);
  useEffect(() => {
    if (seen.current[0] === s.products && seen.current[1] === s.categories) return;
    seen.current = [s.products, s.categories];
    let alive = true;
    fetchMoves().then((m) => { if (alive) setMoves(m); }, () => undefined);
    return () => { alive = false; };
  }, [s.products, s.categories, movesOf]);

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">Catalogue</div><h1>Stocks</h1><div className="sub"><span className="live-dot" aria-hidden="true" />Mis à jour automatiquement après chaque vente{canWrite ? '' : ' · consultation seulement'}</div></div>
        <div className="actions">
          <DownloadButton build={() => stockReport({
            products: byCategory ? null : list, categories: byCategory ? catList : null, movesOf,
            only: selected ? [selected.name, selected.variant].filter(Boolean).join(' ') : selectedCat?.name ?? null,
            filterLabel: [{ tous: null, bas: 'stock bas', rupture: 'rupture' }[filter], !byCategory && family ? `famille ${family}` : null].filter(Boolean).join(' · ') || null, q,
          })} />
          <RefreshButton onRefresh={refresh} done="Stocks à jour." />
        </div>
      </div>
      <div className="split">
        <div className="page-body">
          <div className="stats" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            <div className="card stat"><div className="k"><Icon name="stocks" size={14} />{byCategory ? 'Matières premières suivies' : 'Produits suivis'}</div><div className="v num">{levels.length}</div></div>
            <button className="card stat" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => setFilter('bas')}>
              <div className="k" style={{ color: 'var(--jm-warning)' }}><Icon name="alert" size={14} />Stock bas</div><div className="v num">{low}</div>
            </button>
            <button className="card stat" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => setFilter('rupture')}>
              <div className="k" style={{ color: 'var(--jm-danger)' }}><Icon name="x" size={14} />En rupture</div><div className="v num">{out}</div>
            </button>
          </div>
          <div className="toolbar">
            <div className="seg" role="group" aria-label="Stock affiché">
              {(['produits', 'categories'] as const).map((v) => (
                <button key={v} aria-pressed={view === v} onClick={() => { setView(v); setSelectedId(null); setQ(''); setFilter('tous'); }}>{v === 'produits' ? 'Produits' : 'Matières premières'}</button>
              ))}
            </div>
            <div className="search" style={{ flex: 1, maxWidth: 380, minWidth: 140 }}>
              <Icon name="search" className="lead" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={byCategory ? 'Rechercher une matière première' : 'Rechercher'} aria-label="Filtrer" />
            </div>
            {!byCategory && families.length > 0 && (
              <select className="select" style={{ width: 'auto', minWidth: 170 }} value={family ?? ''} onChange={(e) => setFamily(e.target.value || null)} aria-label="Famille">
                <option value="">Toutes les familles</option>
                {families.map((f) => <option key={f.name} value={f.name}>{f.name} ({f.count})</option>)}
              </select>
            )}
            <div className="seg" role="group" aria-label="Filtre de stock">
              <button aria-pressed={filter === 'tous'} onClick={() => setFilter('tous')}>Tous</button>
              <button aria-pressed={filter === 'bas'} onClick={() => setFilter('bas')}><Icon name="alert" size={14} />Stock bas</button>
              <button aria-pressed={filter === 'rupture'} onClick={() => setFilter('rupture')}><Icon name="x" size={14} />Rupture</button>
            </div>
          </div>
          {byCategory ? (
          <table className="table">
            <thead><tr><th>Matière première</th><th className="right">Quantité</th><th className="right">Seuil</th><th>État</th>{canWrite && <th aria-label="Actions" />}</tr></thead>
            <tbody>
              {catList.map((c) => (
                <tr key={c.id} className="clickable" aria-selected={selectedId === c.id} onClick={() => setSelectedId(selectedId === c.id ? null : c.id)}>
                  <td><button className="cell-product"><Thumb src={c.imageUrl} /><span><span className="cell-title">{c.name}</span><span className="cell-sub">{c.productCount} produit{c.productCount > 1 ? 's' : ''}</span></span></button></td>
                  <td className="right num" style={{ fontWeight: 700, fontSize: '1.05rem' }}>{c.stock === null ? '—' : formatQty(c.stock, c.unit)}</td>
                  <td className="right num muted">{c.stock === null ? '—' : formatQty(c.lowStockThreshold, c.unit)}</td>
                  <td><CategoryStockBadge c={c} /></td>
                  {canWrite && <td className="right"><button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); setAdjust({ category: c }); }}><Icon name="plus" size={16} />Mouvement</button></td>}
                </tr>
              ))}
              {!catList.length && <tr><td colSpan={5}><div className="empty">Aucune matière première dans cette vue.</div></td></tr>}
            </tbody>
          </table>
          ) : (<>
          <table className="table">
            <thead><tr><th>Produit</th><th className="right">Quantité</th><th className="right">Seuil</th><th>État</th>{canWrite && <th aria-label="Actions" />}</tr></thead>
            <tbody>
              {list.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE).map((p) => (
                <tr key={p.id} className="clickable" aria-selected={selected?.id === p.id} onClick={() => setSelectedId(selectedId === p.id ? null : p.id)}>
                  <td>
                    <button className="cell-product" aria-label={`Profil de ${p.name} ${p.variant ?? ''}`}>
                      <Thumb src={p.imageUrl} />
                      <span><span className="cell-title">{p.name}</span><span className="cell-sub">{[p.variant, p.sku].filter(Boolean).join(' · ')}</span></span>
                    </button>
                  </td>
                  <td className="right num" style={{ fontWeight: 700, fontSize: '1.05rem' }}>{p.trackStock ? formatQty(p.stock, p.unit) : '—'}{p.trackStock && p.unit && <div className="cell-sub">{itemsIn(p)} article{itemsIn(p) > 1 ? 's' : ''} de {formatQty(p.unitQuantity, p.unit)}</div>}</td>
                  <td className="right num muted">{p.trackStock ? formatQty(p.lowStockThreshold, p.unit) : '—'}</td>
                  <td><StockBadge p={p} /></td>
                  {canWrite && <td className="right"><button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); setAdjust({ product: p }); }}><Icon name="plus" size={16} />Mouvement</button></td>}
                </tr>
              ))}
              {!list.length && <tr><td colSpan={5}><div className="empty">Aucun produit dans cette vue.</div></td></tr>}
            </tbody>
          </table>
          {list.length > 0 && <Pager page={cur} pages={pages} total={list.length} pageSize={PAGE_SIZE} onChange={setPage} />}
          </>)}
        </div>
        <aside className="panel-side" aria-label={selected ? 'Profil du produit' : 'Mouvements de stock'}>
          {selected && <StockProfile key={selected.id} p={selected} moves={moves} onClose={() => setSelectedId(null)} onAdjust={canWrite ? () => setAdjust({ product: selected }) : undefined} />}
          <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>{selected ? 'Historique des mouvements' : selectedCat ? `Mouvements de « ${selectedCat.name} »` : 'Derniers mouvements'}</h2>
          {moves === null && <div className="empty"><div className="spinner" />Chargement…</div>}
          {moves?.length === 0 && <div className="empty">Aucun mouvement.</div>}
          <div className="stack" style={{ gap: 0 }}>
            {moves?.map((m) => (
              <div key={m.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--jm-line)' }}>
                <div className="spread">
                  <span className="cell-title" style={{ fontSize: '.9rem' }}>{movesOf ? moveLabel(m) : m.productName}</span>
                  <span className={`badge ${m.delta > 0 ? 'ok' : 'neutral'} num`}>{m.delta > 0 ? '+' : '−'}{formatQty(Math.abs(m.delta), m.unit)}</span>
                </div>
                <div className="cell-sub">
                  {time(m.createdAt)} · {!movesOf && `${moveLabel(m)} · `}{m.saleTicket ?? m.userName ?? ''}{m.unitCost !== null ? ` · achat ${formatAmount(m.unitCost)} TND/article` : ''}{m.note ? ` · ${m.note}` : ''}
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>
      {adjust && (
        <AdjustModal target={adjust} onClose={() => setAdjust(null)} onDone={(p) => { if (p) s.patchProduct(p); else void s.reloadCatalog(); setAdjust(null); void loadMoves(); }} />
      )}
    </div>
  );
}
