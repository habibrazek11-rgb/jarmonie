import { useState } from 'react';
import { formatAmount, formatQty, itemsIn, smallUnit, stockLevel, type Product, type StockMovement } from '@jarmonie/shared';
import { Icon } from './Icon';
import { Photo, PhotoViewer } from './Photo';
import { StockBadge } from './StockBadge';

/** Profil d'un produit dans l'écran Stocks : photo, identité, chiffres clés et niveau de stock. */
export function StockProfile({ p, moves, onClose, onAdjust }: {
  p: Product; moves: StockMovement[] | null; onClose: () => void; onAdjust?: () => void;
}) {
  const [zoom, setZoom] = useState(false);
  const title = [p.name, p.variant].filter(Boolean).join(' · ');

  return (
    <section className="profile" data-cat={p.categoryColor ?? undefined} aria-label={`Profil de ${title}`}>
      <div className="profile-hero">
        <Photo src={p.imageUrl} alt={title} />
        <button className="profile-btn close" onClick={onClose} aria-label="Fermer le profil" title="Fermer le profil"><Icon name="x" size={18} /></button>
        {p.imageUrl && <button className="profile-btn zoom" onClick={() => setZoom(true)}><Icon name="eye" size={16} />Voir en entier</button>}
      </div>
      <div className="profile-id">
        <span className="cell-sub admin-meta"><span className="cat-dot" />{p.categories.map((c) => c.name).join(' + ') || 'Sans matière première'}</span>
        <h2>{p.name}</h2>
        <span className="cell-sub num">{[p.variant, p.sku, p.barcode].filter(Boolean).join(' · ')}</span>
      </div>
      <ProductKpis p={p} />
      <StockLevel p={p} last={moves?.[0]} />
      {onAdjust && <button className="btn btn-primary" onClick={onAdjust}><Icon name="plus" size={18} />Nouveau mouvement</button>}
      {zoom && p.imageUrl && <PhotoViewer src={p.imageUrl} title={title} onClose={() => setZoom(false)} />}
    </section>
  );
}

export function ProductKpis({ p }: { p: Product }) {
  return (
    <dl className="profile-kpis">
      <div><dt>En stock</dt><dd className="num">{p.trackStock ? formatQty(p.stock, p.unit) : '—'}</dd></div>
      <div><dt>Seuil bas</dt><dd className="num">{p.trackStock ? formatQty(p.lowStockThreshold, p.unit) : '—'}</dd></div>
      {p.unit && p.trackStock && <div><dt>Par article vendu</dt><dd className="num">{formatQty(p.unitQuantity, p.unit)}</dd></div>}
      {p.unit && p.trackStock && <div><dt>Articles possibles</dt><dd className="num">{itemsIn(p)}</dd></div>}
      {p.categories.filter((c) => c.quantity > 0).map((c) => <div key={c.categoryId}><dt>{c.name} par article</dt><dd className="num">{formatQty(c.quantity, smallUnit(c.unit))}</dd></div>)}
      <div><dt>Prix (TND)</dt><dd className="num">{p.price > 0 ? formatAmount(p.price) : 'À définir'}</dd></div>
      <div><dt>Valeur (TND)</dt><dd className="num">{p.trackStock && p.price > 0 ? formatAmount(p.price * Math.max(0, itemsIn(p))) : '—'}</dd></div>
    </dl>
  );
}

/** Jauge de stock avec repère du seuil bas. */
export function StockLevel({ p, last }: { p: Product; last?: StockMovement }) {
  if (!p.trackStock) return null;
  const level = { rupture: 'out', bas: 'low', ok: 'ok' }[stockLevel(p)];
  // Échelle : le seuil reste toujours visible, même quand le stock est très bas ou très haut.
  const max = Math.max(p.stock, p.lowStockThreshold * 3, 1);
  const pct = (n: number) => `${Math.min(100, Math.max(0, (n / max) * 100))}%`;
  return (
    <div className="profile-level" data-level={level}>
      <div className="spread"><span className="cell-sub">Niveau de stock</span><StockBadge p={p} /></div>
      <div className="gauge" aria-hidden="true"><i style={{ width: pct(p.stock) }} />{p.lowStockThreshold > 0 && <b style={{ left: pct(p.lowStockThreshold) }} />}</div>
      {last && <span className="cell-sub">Dernier mouvement : {new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', dateStyle: 'long' }).format(new Date(last.createdAt))}</span>}
    </div>
  );
}
