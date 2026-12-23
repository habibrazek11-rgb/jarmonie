import { useEffect, useState } from 'react';
import { amountToPercent, formatAmount, formatPercent, marginOf, netCost, parsePercent, percentToAmount, priceFromMargin, PRICE_STEP, type Millimes } from '@jarmonie/shared';
import { MoneyInput } from './MoneyInput';
import { Icon } from './Icon';

/** Saisie d'un pourcentage (« 12,5 »), converti en centièmes de % (1250). */
export function PercentInput({ value, onChange, ...rest }: { value: number | null; onChange: (v: number | null) => void; 'aria-label'?: string; id?: string; disabled?: boolean }) {
  const [text, setText] = useState(value == null ? '' : formatPercent(value));
  useEffect(() => {
    if (parsePercent(text) !== value) setText(value == null ? '' : formatPercent(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const invalid = text.trim() !== '' && parsePercent(text) === null;
  return (
    <div className="input-suffix">
      <input {...rest} className="input num" inputMode="decimal" autoComplete="off" value={text} aria-invalid={invalid || undefined}
        onChange={(e) => { setText(e.target.value); onChange(parsePercent(e.target.value)); }}
        onFocus={(e) => e.target.select()} />
      <span aria-hidden="true">%</span>
    </div>
  );
}

export interface Pricing {
  /** Prix d'achat d'un article avant remise ; null : non renseigné. */
  purchasePrice: Millimes | null;
  /** Remise fournisseur en millimes. */
  purchaseDiscount: Millimes;
  /** Prix de vente ; null : saisie invalide. */
  price: Millimes | null;
}

/** Erreur à afficher avant l'enregistrement, ou null. */
export function pricingError(v: Pricing, discountValid: boolean): string | null {
  if (!discountValid) return 'Remise fournisseur invalide (exemple : 10 ou 1,500).';
  if (v.purchaseDiscount > 0 && (v.purchasePrice === null || v.purchaseDiscount > v.purchasePrice)) return 'La remise fournisseur dépasse le prix d’achat.';
  return null;
}

/**
 * Prix d'achat → remise fournisseur → prix d'achat net → marge → prix de vente.
 * La marge saisie calcule le prix de vente ; un prix de vente saisi recalcule la marge.
 * Changer le prix d'achat ou la remise garde la marge et met le prix de vente à jour.
 */
export function PricingFields({ value: v, onChange, onDiscountValid, priceLabel = 'Prix de vente (TND) *', autoFocus }: {
  value: Pricing; onChange: (v: Pricing) => void; onDiscountValid?: (ok: boolean) => void; priceLabel?: string; autoFocus?: boolean;
}) {
  const net = v.purchasePrice === null ? null : netCost(v.purchasePrice, v.purchaseDiscount);
  const [mode, setMode] = useState<'percent' | 'amount'>('percent');
  const [discBp, setDiscBp] = useState<number | null>(v.purchasePrice ? amountToPercent(v.purchasePrice, v.purchaseDiscount) : 0);
  const [discAmount, setDiscAmount] = useState<Millimes | null>(v.purchaseDiscount);
  const [margin, setMargin] = useState<number | null>(v.price === null ? null : marginOf(v.price, net));
  const discountValid = mode === 'percent' ? discBp !== null : discAmount !== null;
  useEffect(() => { onDiscountValid?.(discountValid); }, [discountValid, onDiscountValid]);

  /** Nouveau coût : la marge choisie s'applique au nouveau prix d'achat net. */
  const withCost = (purchasePrice: Millimes | null, purchaseDiscount: Millimes) => {
    const n = purchasePrice === null ? null : netCost(purchasePrice, purchaseDiscount);
    const price = n && margin !== null ? priceFromMargin(n, margin) : v.price;
    onChange({ purchasePrice, purchaseDiscount, price });
  };
  const setGross = (g: Millimes | null) => {
    const d = g === null ? 0 : mode === 'percent' ? percentToAmount(g, discBp ?? 0) : discAmount ?? 0;
    if (mode === 'amount' && g) setDiscBp(amountToPercent(g, d));
    withCost(g, d);
  };
  const setPercent = (bp: number | null) => {
    setDiscBp(bp);
    const d = v.purchasePrice === null ? 0 : percentToAmount(v.purchasePrice, bp ?? 0);
    setDiscAmount(d);
    withCost(v.purchasePrice, d);
  };
  const setAmount = (a: Millimes | null) => {
    setDiscAmount(a);
    if (v.purchasePrice) setDiscBp(amountToPercent(v.purchasePrice, a ?? 0));
    withCost(v.purchasePrice, a ?? 0);
  };
  const changeMode = (m: 'percent' | 'amount') => {
    if (m === mode) return;
    setMode(m);
    // Même remise, autre écriture.
    setDiscAmount(v.purchaseDiscount);
    setDiscBp(v.purchasePrice ? amountToPercent(v.purchasePrice, v.purchaseDiscount) : 0);
  };
  const setMarginBp = (bp: number | null) => {
    setMargin(bp);
    if (net && bp !== null) onChange({ ...v, price: priceFromMargin(net, bp) });
  };
  const setPrice = (p: Millimes | null) => {
    if (p !== null) setMargin(marginOf(p, net));
    onChange({ ...v, price: p });
  };

  const profit = net !== null && v.price !== null ? v.price - net : null;
  const real = v.price !== null ? marginOf(v.price, net) : null;
  const tooBig = v.purchaseDiscount > 0 && v.purchasePrice !== null && v.purchaseDiscount > v.purchasePrice;

  return (
    <div className="unit-box pricing">
      <div className="pricing-grid">
        <label className="field"><span>Prix d’achat (TND)</span>
          <MoneyInput value={v.purchasePrice} onChange={setGross} aria-label="Prix d’achat en TND" data-autofocus={autoFocus} />
        </label>
        <div className="field">
          <span className="spread"><span>Remise fournisseur</span>
            <span className="seg seg-mini" role="group" aria-label="Remise en">
              <button type="button" aria-pressed={mode === 'percent'} onClick={() => changeMode('percent')}>%</button>
              <button type="button" aria-pressed={mode === 'amount'} onClick={() => changeMode('amount')}>TND</button>
            </span>
          </span>
          {mode === 'percent'
            ? <PercentInput value={discBp} onChange={setPercent} aria-label="Remise fournisseur en pour cent" disabled={v.purchasePrice === null} />
            : <MoneyInput value={discAmount} onChange={setAmount} aria-label="Remise fournisseur en TND" disabled={v.purchasePrice === null} />}
        </div>
        <label className="field"><span>Marge (%)</span>
          <PercentInput value={margin} onChange={setMarginBp} aria-label="Marge en pour cent" disabled={!net} />
        </label>
        <label className="field"><span>{priceLabel}</span>
          <MoneyInput value={v.price} onChange={setPrice} aria-label="Prix de vente en TND" />
        </label>
      </div>
      <div className="pricing-summary" role="status">
        {v.purchasePrice === null ? (
          <span className="field-hint">Saisissez le prix d’achat et la remise : la marge calcule le prix de vente (arrondi à {formatAmount(PRICE_STEP)} TND au-dessus).</span>
        ) : tooBig ? (
          <span className="field-error"><Icon name="alert" size={14} />La remise dépasse le prix d’achat.</span>
        ) : (<>
          <span>Prix d’achat net <b className="num">{formatAmount(net!)} TND</b>{v.purchaseDiscount > 0 && <small className="muted num"> (−{formatAmount(v.purchaseDiscount)})</small>}</span>
          {profit !== null && <span className={profit < 0 ? 'text-danger' : undefined}>{profit < 0 ? 'Perte' : 'Bénéfice'} <b className="num">{formatAmount(Math.abs(profit))} TND</b> par article</span>}
          {real !== null && <span>Marge réelle <b className="num">{formatPercent(real)} %</b></span>}
        </>)}
      </div>
      {profit !== null && profit < 0 && <div className="notice warning"><Icon name="alert" />Le prix de vente est inférieur au prix d’achat net : chaque vente fait perdre {formatAmount(-profit)} TND.</div>}
    </div>
  );
}
