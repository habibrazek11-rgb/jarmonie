import { useEffect, useMemo, useRef } from 'react';
import { categoryLevel, formatQty, itemsIn, stockLevel, type Category, type ClubSummary, type ClubTodo, type Product } from '@jarmonie/shared';
import { useToast } from './Toasts';
import { Icon, type IconName } from './Icon';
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
    ...categories.map((c) => ({ key: `c${c.id}`, level: categoryLevel(c), name: `matière première ${c.name}`, left: formatQty(c.stock ?? 0, c.unit), empty: !c.stock, items: -1, focus: { category: c } })),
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

const TODO_ICON: Record<ClubTodo['kind'], IconName> = { cadeau: 'gift', anniversaire: 'heart', message: 'send', echec: 'alert' };

/** Prévient le responsable : à l'ouverture s'il y a des choses à faire au Club, puis à chaque nouveauté (sauf s'il est déjà sur le Club). */
export function useClubAlerts(club: ClubSummary | null, onClub: boolean) {
  const toast = useToast();
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!club) return;
    const before = known.current;
    known.current = new Set(club.todo.map((t) => t.key));
    if (!before) {
      const n = club.todo.length;
      if (n) toast('info', n === 1 ? `Club : ${club.todo[0]!.title}.` : `Club : ${n} choses à faire aujourd’hui. Ouvrez la cloche pour la liste.`, ALERT_MS);
      return;
    }
    if (onClub) return;
    const fresh = club.todo.filter((t) => !before.has(t.key));
    if (fresh.length > 3) toast('info', `Club : ${fresh.length} nouvelles choses à faire. Ouvrez la cloche pour la liste.`, ALERT_MS);
    else for (const t of fresh) toast('info', `Club : ${t.title}.`, ALERT_MS);
  }, [club, onClub, toast]);
}

/** Notifications ouvertes par la cloche de la barre de navigation : Club, puis stocks. */
export function StockAlertsPanel({ list, todo, onOpen, onClub }: { list: StockAlert[]; todo: ClubTodo[]; onOpen: (f: StockFocus) => void; onClub: () => void }) {
  return (
    <div className="user-menu stock-alerts" role="dialog" aria-label="Notifications">
      <div className="head">
        <strong>Notifications</strong>
        <span>{[todo.length && `${todo.length} à faire au Club`, list.length && `${list.length} stock${list.length > 1 ? 's' : ''} à réapprovisionner`].filter(Boolean).join(' · ') || 'Tout est à jour'}</span>
      </div>
      {(todo.length > 0 || list.length > 0) && (
        <div className="alert-list">
          {todo.length > 0 && <div className="alert-title">Club</div>}
          {todo.map((t) => (
            <button key={t.key} className="alert-row" data-kind={t.kind} onClick={onClub}>
              <span className="alert-icon"><Icon name={TODO_ICON[t.kind]} size={20} /></span>
              <span><span className="cell-title">{t.title}</span><span className="cell-sub">{t.detail}</span></span>
              <Icon name="arrowRight" size={16} />
            </button>
          ))}
          {todo.length > 0 && list.length > 0 && <div className="alert-title">Stocks</div>}
          {list.map(({ key, focus }) => ('product' in focus ? (
            <button key={key} className="alert-row" onClick={() => onOpen(focus)}>
              <Thumb src={focus.product.imageUrl} />
              <span><span className="cell-title">{focus.product.name}</span><span className="cell-sub">{[focus.product.variant, focus.product.sku].filter(Boolean).join(' · ')}</span></span>
              <StockBadge p={focus.product} />
            </button>
          ) : (
            <button key={key} className="alert-row" onClick={() => onOpen(focus)}>
              <Thumb src={focus.category.imageUrl} />
              <span><span className="cell-title">{focus.category.name}</span><span className="cell-sub">Matière première · {focus.category.productCount} produit{focus.category.productCount > 1 ? 's' : ''}</span></span>
              <CategoryStockBadge c={focus.category} />
            </button>
          )))}
        </div>
      )}
      {!list.length && !todo.length && <div className="body"><span className="row"><Icon name="check" size={18} />Rien à signaler.</span></div>}
    </div>
  );
}
