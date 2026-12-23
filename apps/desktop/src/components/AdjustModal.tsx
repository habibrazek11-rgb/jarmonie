import { useState } from 'react';
import { formatAmount, formatQty, type Category, type Product } from '@jarmonie/shared';
import { useSession } from '../session';
import { call, errorMessage } from '../lib/api';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { QtyInput } from './QtyInput';
import type { StockFocus } from './StockAlerts';
import { useToast } from './Toasts';
import { PricingFields, pricingError, type Pricing } from './PricingFields';

/** Réapprovisionnement, ajustement ou inventaire d'un produit ou d'une catégorie. onDone reçoit le produit modifié, ou null pour une catégorie. */
export function AdjustModal({ target, onClose, onDone }: { target: StockFocus; onClose: () => void; onDone: (p: Product | null) => void }) {
  const toast = useToast();
  const { categories, can } = useSession();
  const { key, name, stock, unit } = 'product' in target
    ? { key: { productId: target.product.id }, name: [target.product.name, target.product.variant].filter(Boolean).join(' '), stock: target.product.stock, unit: target.product.unit }
    : { key: { categoryId: target.category.id }, name: target.category.name, stock: target.category.stock ?? 0, unit: target.category.unit };
  const [reason, setReason] = useState<'reapprovisionnement' | 'ajustement' | 'inventaire'>('reapprovisionnement');
  const [n, setValue] = useState<number | null>(null);
  const [sign, setSign] = useState<1 | -1>(-1);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const next = n === null ? null : reason === 'inventaire' ? n : stock + (reason === 'ajustement' ? sign * n : n);

  // Catégories du produit : prélevées quand des articles entrent en stock, rendues quand ils en sortent (sauf casse ou perte).
  const [chosen, setChosen] = useState<boolean | null>(null);
  const product = 'product' in target ? target.product : null;
  const items = product && next !== null && next >= 0 ? Math.floor(next / product.unitQuantity) - Math.floor(stock / product.unitQuantity) : 0;
  const effects = (product?.categories ?? []).flatMap((l) => {
    const c = categories.find((x) => x.id === l.categoryId);
    if (!c || c.stock === null || !l.quantity) return [];
    const take = items > 0 ? (product!.drawOnStock && product!.trackStock ? items * l.quantity : 0) : -Math.min(-items, Math.floor(l.drawn / l.quantity)) * l.quantity;
    return take ? [{ c, stock: c.stock, take }] : [];
  });
  const update = chosen ?? (items > 0 || reason !== 'ajustement');
  const short = update ? effects.find((e) => e.stock < e.take) : undefined;

  // Réapprovisionnement d'un produit : prix d'achat de la livraison, remise et nouveau prix de vente.
  const buying = !!product && reason === 'reapprovisionnement' && can('catalog.write');
  const [pricing, setPricing] = useState<Pricing>({ purchasePrice: product?.purchasePrice ?? null, purchaseDiscount: product?.purchaseDiscount ?? 0, price: product?.price ?? null });
  const [discountOk, setDiscountOk] = useState(true);
  const costChanged = buying && pricing.purchasePrice !== null
    && (pricing.purchasePrice !== product!.purchasePrice || pricing.purchaseDiscount !== product!.purchaseDiscount || pricing.price !== product!.price);

  const save = async () => {
    if (n === null || next === null) return setError(unit ? `Saisissez une quantité en ${unit}.` : 'Saisissez une quantité.');
    if (next < 0) return setError('Le stock ne peut pas devenir négatif.');
    if (short) return setError(`Stock de « ${short.c.name} » insuffisant : il reste ${formatQty(short.stock, short.c.unit)}, il faut ${formatQty(short.take, short.c.unit)}.`);
    if (buying) {
      if (pricing.price === null) return setError('Prix de vente invalide (exemple : 12,500).');
      const problem = pricingError(pricing, discountOk);
      if (problem) return setError(problem);
    }
    setBusy(true);
    try {
      const r = await call<{ product?: Product; category?: Category }>('POST', '/stock/adjustments', {
        ...key,
        mode: reason === 'inventaire' ? 'set' : 'delta',
        value: reason === 'inventaire' ? n : reason === 'ajustement' ? sign * n : n,
        reason,
        note: note.trim() || null,
        ...(effects.length ? { updateCategories: update } : {}),
        ...(costChanged ? {
          purchase: {
            price: pricing.purchasePrice, discount: pricing.purchaseDiscount,
            ...(pricing.price !== product!.price ? { salePrice: pricing.price } : {}),
          },
        } : {}),
      });
      const repriced = costChanged && pricing.price !== product!.price;
      toast('success', `Stock mis à jour : ${formatQty((r.product ?? r.category)?.stock ?? next, unit)}.${repriced ? ` Nouveau prix de vente : ${formatAmount(pricing.price!)} TND.` : costChanged ? ' Prix d’achat enregistré.' : ''}`);
      onDone(r.product ?? null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Mouvement de stock — ${name}`} onClose={onClose} wide={!!product && can('catalog.write')}
      footer={<>
        <button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={busy || next == null || next < 0} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button>
      </>}>
      <div className="seg" role="group" aria-label="Type de mouvement">
        <button aria-pressed={reason === 'reapprovisionnement'} onClick={() => setReason('reapprovisionnement')}>Réapprovisionnement</button>
        <button aria-pressed={reason === 'ajustement'} onClick={() => setReason('ajustement')}>Ajustement</button>
        <button aria-pressed={reason === 'inventaire'} onClick={() => setReason('inventaire')}>Inventaire</button>
      </div>
      {reason === 'ajustement' && (
        <div className="seg" role="group" aria-label="Sens">
          <button aria-pressed={sign === -1} onClick={() => setSign(-1)}><Icon name="minus" size={14} />Retirer (casse, perte…)</button>
          <button aria-pressed={sign === 1} onClick={() => setSign(1)}><Icon name="plus" size={14} />Ajouter</button>
        </div>
      )}
      <label className="field">
        <span>{reason === 'inventaire' ? 'Quantité comptée' : 'Quantité'}</span>
        <QtyInput value={n} unit={unit} onChange={setValue} data-autofocus onEnter={() => void save()} />
      </label>
      {buying && (
        <section className="stack" style={{ gap: 6 }} aria-label="Prix d’achat de la livraison">
          <span className="field-hint"><b>Prix d’achat de cette livraison</b>, par article : la marge s’applique au nouveau prix d’achat net et propose le prix de vente.</span>
          <PricingFields value={pricing} onChange={setPricing} onDiscountValid={setDiscountOk} priceLabel="Prix de vente (TND)" />
          {product!.purchasePrice !== null && costChanged && pricing.price !== product!.price && (
            <span className="field-hint">Prix de vente actuel {formatAmount(product!.price)} TND → <b>{pricing.price === null ? '—' : formatAmount(pricing.price)} TND</b> après l’enregistrement.</span>
          )}
        </section>
      )}
      <label className="field"><span>Note (facultatif)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="N° de bon de livraison, motif…" /></label>
      <div className="card card-pad spread">
        <span className="muted">Stock actuel <b className="num" style={{ color: 'var(--jm-ink)' }}>{formatQty(stock, unit)}</b></span>
        <span>→ Nouveau stock <b className="num" style={{ fontSize: '1.3rem' }}>{next === null ? '—' : formatQty(next, unit)}</b></span>
      </div>
      {effects.length > 0 && (
        <div className="cat-effect">
          <label className="check"><input type="checkbox" checked={update} onChange={(e) => setChosen(e.target.checked)} />{items > 0 ? 'Prélever dans le stock des matières premières' : 'Rendre au stock des matières premières'}</label>
          {update ? effects.map((e) => (
            <div key={e.c.id} className="spread" data-cat={e.c.color}>
              <span className="row" style={{ gap: 8 }}><span className="cat-dot" />{e.c.name}</span>
              <span className={`num${e.stock < e.take ? ' text-danger' : ''}`}>{formatQty(e.stock, e.c.unit)} → <b>{e.stock < e.take ? 'insuffisant' : formatQty(e.stock - e.take, e.c.unit)}</b></span>
            </div>
          )) : <span className="field-hint">{items > 0 ? 'Le stock des matières premières sera retiré à la vente de ces articles.' : 'Articles cassés ou perdus : le stock des matières premières ne change pas.'}</span>}
        </div>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
