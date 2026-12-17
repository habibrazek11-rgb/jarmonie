import { useEffect, useMemo, useRef } from 'react';
import { categoryLevel, formatQty, itemsIn, stockLevel, type Category, type Product } from '@jarmonie/shared';
import { useToast } from './Toasts';
import { Icon } from './Icon';
import { Thumb } from './Photo';
import { CategoryStockBadge, StockBadge } from './StockBadge';

type Level = 'ok' | 'bas' | 'rupture';
const RANK: Record<Level, number> = { ok: 0, bas: 1, rupture: 2 };
const ALERT_MS = 9000;

/** Produit ou catégorie à afficher dans l'écran Stocks. */
export type StockFocus = { product: Product } | { category: Category };
interface StockAlert { key: string; level: Level; name: string; left: string; empty: boolean; items: number; focus: StockFocus }

function productLevel(p: Product): Level {
  // Un produit sans prix n'est pas encore en vente : son stock à 0 n'est pas une alerte.
  if (!p.active || !p.trackStock || p.price <= 0) return 'ok';
  return stockLevel(p);
}

/**
 * Catégories et produits à réapprovisionner, ruptures d'abord. Prévient au moment où un stock devient bas ou tombe en rupture
 * (vente, ajustement ou autre poste), et une fois à l'ouverture de la session s'il y en a déjà.
 */
export function useStockAlerts(products: Product[], categories: Category[]): { list: StockAlert[]; out: number } {
  const toast = useToast();
  const known = useRef<Map<string, Level> | null>(null);
  const all = useMemo<StockAlert[]>(() => [
    ...categories.map((c) => ({ key: `c${c.id}`, level: categoryLevel(c), name: `catégorie ${c.name}`, left: formatQty(c.stock ?? 0, c.unit), empty: !c.stock, items: -1, focus: { category: c } })),
    ...products.map((p) => ({ key: `p${p.id}`, level: productLevel(p), name: [p.name, p.variant].filter(Boolean).join(' '), left: formatQty(p.stock, p.unit), empty: p.stock <= 0, items: itemsIn(p), focus: { product: p } })),
  ], [products, categories]);
  const list = useMemo(
    () => all.filter((a) => a.level !== 'ok').sort((a, b) => RANK[b.level] - RANK[a.level] || a.items - b.items || a.name.localeCompare(b.name, 'fr')),
    [all],
  );
  const out = list.filter((a) => a.level === 'rupture').length;

  useEffect(() => {
    if (!products.length) return;
    const before = known.current;
    known.current = new Map(all.map((a) => [a.key, a.level]));
    if (!before) {
      const low = list.length - out;
      const parts = [out && `${out} en rupture`, low && `${low} en stock bas`].filter(Boolean);
      if (parts.length) toast('warning', `Stock à surveiller : ${parts.join(', ')}.`, ALERT_MS);
      return;
    }
    const worse = list.filter((a) => { const b = before.get(a.key); return b !== undefined && RANK[a.level] > RANK[b]; });
    if (worse.length > 3) {
      toast('warning', `${worse.length} stocks viennent de devenir bas ou de tomber en rupture : ouvrez la cloche pour la liste.`, ALERT_MS);
      return;
    }
    for (const a of worse) {
      if (a.level === 'rupture') toast('error', a.empty ? `Rupture de stock : ${a.name}.` : `Rupture de stock : ${a.name}, il reste ${a.left}, pas assez pour un article.`, ALERT_MS);
      else toast('warning', `Stock bas : ${a.name}, il en reste ${a.left}.`, ALERT_MS);
    }
  }, [all, products, list, out, toast]);

  return { list, out };
}

/** Liste ouverte par la cloche de la barre de navigation. */
export function StockAlertsPanel({ list, onOpen }: { list: StockAlert[]; onOpen: (f: StockFocus) => void }) {
  return (
    <div className="user-menu stock-alerts" role="dialog" aria-label="Alertes de stock">
      <div className="head">
        <strong>Alertes de stock</strong>
        <span>{list.length ? `${list.length} stock${list.length > 1 ? 's' : ''} à réapprovisionner` : 'Tous les stocks sont suffisants'}</span>
      </div>
      {list.length > 0 && (
        <div className="alert-list">
          {list.map(({ key, focus }) => ('product' in focus ? (
            <button key={key} className="alert-row" onClick={() => onOpen(focus)}>
              <Thumb src={focus.product.imageUrl} />
              <span><span className="cell-title">{focus.product.name}</span><span className="cell-sub">{[focus.product.variant, focus.product.sku].filter(Boolean).join(' · ')}</span></span>
              <StockBadge p={focus.product} />
            </button>
          ) : (
            <button key={key} className="alert-row" onClick={() => onOpen(focus)}>
              <Thumb src={focus.category.imageUrl} />
              <span><span className="cell-title">{focus.category.name}</span><span className="cell-sub">Catégorie · {focus.category.productCount} produit{focus.category.productCount > 1 ? 's' : ''}</span></span>
              <CategoryStockBadge c={focus.category} />
            </button>
          )))}
        </div>
      )}
      {!list.length && <div className="body"><span className="row"><Icon name="check" size={18} />Rien à signaler.</span></div>}
    </div>
  );
}
