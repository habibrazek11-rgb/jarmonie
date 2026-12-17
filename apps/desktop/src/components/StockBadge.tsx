import { useContext } from 'react';
import { categoryLevel, formatQty, itemsIn, itemsPossible, stockLevel, type Category, type Product } from '@jarmonie/shared';
import { SessionCtx } from '../session';
import { Icon } from './Icon';

export const categoryStock = (categories: Category[]) => new Map(categories.map((c) => [c.id, c.stock]));

const Out = () => <span className="badge out"><Icon name="x" size={12} />Rupture</span>;

/** remaining : stock du produit après le panier en cours ; possible : articles encore vendables, stock des catégories compris. */
export function StockBadge({ p, remaining, possible }: { p: Product; remaining?: number; possible?: number }) {
  const categories = useContext(SessionCtx)?.categories ?? [];
  const items = possible ?? (p.trackStock ? itemsIn(p) : itemsPossible(p, categoryStock(categories)));
  if (items <= 0) return <Out />;
  if (!p.trackStock) {
    return Number.isFinite(items)
      ? <span className="badge ok"><Icon name="check" size={12} />{items} possible{items > 1 ? 's' : ''}</span>
      : <span className="badge neutral">Non suivi</span>;
  }
  const n = remaining ?? p.stock;
  if (stockLevel(p, n) === 'bas') return <span className="badge low"><Icon name="alert" size={12} />{p.unit ? `Reste ${formatQty(n, p.unit)}` : `${n} restant${n > 1 ? 's' : ''}`}</span>;
  return <span className="badge ok"><Icon name="check" size={12} />{formatQty(n, p.unit)} en stock</span>;
}

export function CategoryStockBadge({ c }: { c: Category }) {
  if (c.stock === null) return <span className="badge neutral">Stock non suivi</span>;
  const level = categoryLevel(c);
  if (level === 'rupture') return c.stock > 0 ? <span className="badge out" title="Plus assez pour vendre un article"><Icon name="x" size={12} />Insuffisant : {formatQty(c.stock, c.unit)}</span> : <Out />;
  if (level === 'bas') return <span className="badge low"><Icon name="alert" size={12} />Reste {formatQty(c.stock, c.unit)}</span>;
  return <span className="badge ok"><Icon name="check" size={12} />{formatQty(c.stock, c.unit)} en stock</span>;
}
