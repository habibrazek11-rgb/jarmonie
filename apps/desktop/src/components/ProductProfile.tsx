import { useEffect, useState } from 'react';
import { formatAmount, formatPercent, formatQty, productMargin, type Product, type ProductStats, type StockMovement } from '@jarmonie/shared';
import { useSession } from '../session';
import { call, errorMessage } from '../lib/api';
import { moveLabel } from '../lib/moves';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Photo, Thumb } from './Photo';
import { ProductKpis, StockLevel } from './StockProfile';
import { useToast } from './Toasts';

const day = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', dateStyle: 'long' });
const dayTime = new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', dateStyle: 'short', timeStyle: 'short' });
const fullName = (p: Product) => [p.name, p.variant].filter(Boolean).join(' ');

/** Profil d'un produit (écran Produits) : photo entière, chiffres clés, ventes et derniers mouvements. */
export function ProductProfile({ product: p, onClose, onEdit, onDelete }: { product: Product; onClose: () => void; onEdit: () => void; onDelete: () => void }) {
  const [stats, setStats] = useState<ProductStats | null>(null);
  const [moves, setMoves] = useState<StockMovement[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    Promise.all([
      call<{ stats: ProductStats }>('GET', `/products/${p.id}/stats`),
      call<{ movements: StockMovement[] }>('GET', `/stock/movements?limit=5&productId=${p.id}`),
    ]).then(([a, b]) => { if (alive) { setStats(a.stats); setMoves(b.movements); } }, (e) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [p.id]);

  return (
    <Modal title="Profil du produit" onClose={onClose} wide
      footer={<>
        <button className="btn btn-danger push-left" onClick={onDelete}><Icon name="trash" size={18} />Supprimer</button>
        <button className="btn" onClick={onClose}>Fermer</button>
        <button className="btn btn-primary" data-autofocus onClick={onEdit}><Icon name="edit" size={18} />Modifier</button>
      </>}>
      <div className="product-profile" data-cat={p.categoryColor ?? undefined}>
        <div className="product-profile-photo"><Photo src={p.imageUrl} alt={fullName(p)} /></div>
        <div className="stack">
          <div className="profile-id">
            {p.family && <span className="family-tag"><Icon name="tag" size={12} />Famille {p.family}</span>}
            <span className="cell-sub admin-meta"><span className="cat-dot" />{p.categories.map((c) => c.name).join(' + ') || 'Sans matière première'}{!p.active && <span className="badge neutral">Retiré de la vente</span>}</span>
            <h2>{p.name}</h2>
            <span className="cell-sub num">{[p.variant, p.sku, p.barcode].filter(Boolean).join(' · ')}</span>
          </div>
          <ProductKpis p={p} />
          <StockLevel p={p} />
        </div>
      </div>
      <PriceDetails p={p} />
      {error ? <div className="notice danger" role="alert"><Icon name="alert" />{error}</div> : (
        <div className="grid-2">
          <section>
            <h3 className="profile-title">Ventes</h3>
            {!stats ? <span className="cell-sub">Chargement…</span> : stats.salesCount === 0 ? <span className="cell-sub">Ce produit n’a pas encore été vendu.</span> : (
              <dl className="profile-list">
                <div><dt>Quantité vendue</dt><dd className="num">{stats.quantitySold}</dd></div>
                <div><dt>Tickets</dt><dd className="num">{stats.salesCount}</dd></div>
                <div><dt>Montant avant remises</dt><dd className="num">{formatAmount(stats.amount)} TND</dd></div>
                <div><dt>Dernière vente</dt><dd>{stats.lastSaleAt ? day.format(new Date(stats.lastSaleAt)) : '—'}</dd></div>
              </dl>
            )}
          </section>
          <section>
            <h3 className="profile-title">Derniers mouvements</h3>
            {!moves ? <span className="cell-sub">Chargement…</span> : !moves.length ? <span className="cell-sub">Aucun mouvement de stock.</span> : (
              <dl className="profile-list">
                {moves.map((m) => (
                  <div key={m.id}>
                    <dt>{moveLabel(m)}<small className="num">{dayTime.format(new Date(m.createdAt))}</small></dt>
                    <dd><span className={`badge ${m.delta > 0 ? 'ok' : 'neutral'} num`}>{m.delta > 0 ? '+' : '−'}{formatQty(Math.abs(m.delta), m.unit)}</span></dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

/** Prix d'achat, remise fournisseur, prix d'achat net, bénéfice et marge. */
function PriceDetails({ p }: { p: Product }) {
  const m = productMargin(p);
  return (
    <section>
      <h3 className="profile-title">Prix et marge</h3>
      {!m ? <span className="cell-sub">Prix d’achat non renseigné : saisissez-le dans « Modifier » ou lors d’un réapprovisionnement pour connaître la marge.</span> : (
        <dl className="profile-list profile-cols">
          <div><dt>Prix d’achat</dt><dd className="num">{formatAmount(p.purchasePrice!)} TND</dd></div>
          <div><dt>Remise fournisseur</dt><dd className="num">{p.purchaseDiscount ? `−${formatAmount(p.purchaseDiscount)} TND` : '—'}</dd></div>
          <div><dt>Prix d’achat net</dt><dd className="num">{formatAmount(m.net)} TND</dd></div>
          <div><dt>Prix de vente</dt><dd className="num">{formatAmount(p.price)} TND</dd></div>
          <div><dt>{m.profit < 0 ? 'Perte par article' : 'Bénéfice par article'}</dt><dd className={`num${m.profit < 0 ? ' text-danger' : ''}`}>{formatAmount(Math.abs(m.profit))} TND</dd></div>
          <div><dt>Marge</dt><dd className={`num${m.profit < 0 ? ' text-danger' : ''}`}>{m.margin === null ? '—' : `${formatPercent(m.margin)} %`}</dd></div>
        </dl>
      )}
    </section>
  );
}

/** Suppression définitive d'un produit jamais vendu ; un produit déjà vendu est seulement retiré de la vente. */
export function DeleteProduct({ product: p, onClose, onDone }: { product: Product; onClose: () => void; onDone: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [stats, setStats] = useState<ProductStats | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    call<{ stats: ProductStats }>('GET', `/products/${p.id}/stats`).then((r) => { if (alive) setStats(r.stats); }, (e) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [p.id]);
  const sold = !!stats && stats.salesCount > 0;

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await action();
      s.setCart((c) => c.filter((l) => l.productId !== p.id));
      toast('success', message);
      await s.reloadCatalog();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const del = () => run(() => call('DELETE', `/products/${p.id}`), `« ${fullName(p)} » supprimé.`);
  const retire = () => run(() => call('PUT', `/products/${p.id}`, {
    sku: p.sku, barcode: p.barcode, name: p.name, variant: p.variant, categoryId: p.categoryId, price: p.price,
    trackStock: p.trackStock, lowStockThreshold: p.lowStockThreshold, active: false,
  }), `« ${fullName(p)} » retiré de la vente.`);

  return (
    <Modal title={sold ? 'Ce produit ne peut pas être supprimé' : 'Supprimer ce produit ?'} onClose={onClose} locked={busy}
      footer={<>
        <button className="btn" data-autofocus disabled={busy} onClick={onClose}>Annuler</button>
        {sold
          ? p.active && <button className="btn btn-primary" disabled={busy} onClick={() => void retire()}><Icon name="eyeOff" size={18} />Retirer de la vente</button>
          : <button className="btn btn-danger" disabled={busy || !stats} onClick={() => void del()}><Icon name="trash" size={18} />{busy ? 'Suppression…' : 'Supprimer définitivement'}</button>}
      </>}>
      <div className="row" style={{ gap: 12 }}>
        <Thumb src={p.imageUrl} />
        <div><div className="cell-title">{fullName(p)}</div><div className="cell-sub">{p.sku}{p.trackStock ? ` · ${formatQty(p.stock, p.unit)} en stock` : ''}</div></div>
      </div>
      {sold ? (
        <div className="notice warning"><Icon name="alert" /><div><strong>Déjà vendu : {stats.salesCount} ticket{stats.salesCount > 1 ? 's' : ''}</strong>
          {p.active
            ? 'Vos tickets et vos revenus en dépendent. Retirez-le plutôt de la vente : il disparaît de la caisse et reste dans Produits → Inactifs.'
            : 'Vos tickets et vos revenus en dépendent. Il est déjà retiré de la vente.'}</div></div>
      ) : (
        <p style={{ margin: 0 }}>Le produit, sa photo et son historique de stock seront supprimés définitivement.{p.categories.some((c) => c.drawn > 0) && ' Le stock utilisé revient dans ses matières premières.'}</p>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
