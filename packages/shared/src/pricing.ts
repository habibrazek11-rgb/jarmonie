/**
 * Prix d'achat, remise fournisseur, marge et prix de vente.
 * Montants en millimes entiers ; pourcentages en centièmes de % (1250 = 12,50 %). Aucun flottant.
 *
 * Prix d'achat net = prix d'achat − remise fournisseur.
 * Marge (taux de marge) = (prix de vente − prix d'achat net) ÷ prix d'achat net.
 */
import type { Millimes } from './money.js';

/** Pas d'arrondi du prix de vente proposé : 100 millimes (0,100 TND), vers le haut pour ne jamais passer sous la marge voulue. */
export const PRICE_STEP: Millimes = 100;

/** Pourcentage maximal saisi (remise ou marge) : 1 000 %. */
export const MAX_PERCENT_BP = 100_000;

/** Remise en % → montant en millimes (arrondi au millime le plus proche). */
export function percentToAmount(gross: Millimes, bp: number): Millimes {
  return Math.floor((gross * bp + 5000) / 10000);
}

/** Remise en millimes → % en centièmes (arrondi). 0 si le prix d'achat est nul. */
export function amountToPercent(gross: Millimes, amount: Millimes): number {
  return gross > 0 ? Math.floor((amount * 10000 * 2 + gross) / (gross * 2)) : 0;
}

/** Prix d'achat net, jamais négatif. */
export function netCost(gross: Millimes, discount: Millimes): Millimes {
  return Math.max(0, gross - discount);
}

/** Prix de vente pour une marge donnée, arrondi au pas supérieur. */
export function priceFromMargin(net: Millimes, marginBp: number, step: Millimes = PRICE_STEP): Millimes {
  const raw = net * (10000 + marginBp); // en dix-millièmes de millime
  const unit = 10000 * step;
  return Math.ceil(raw / unit) * step;
}

/** Marge réelle d'un prix de vente, en centièmes de % (arrondie). null : prix d'achat inconnu ou nul. */
export function marginOf(price: Millimes, net: Millimes | null): number | null {
  if (!net || net <= 0) return null;
  const n = (price - net) * 10000;
  return Math.sign(n) * Math.floor((Math.abs(n) * 2 + net) / (net * 2));
}

/** Coût et marge d'un produit, si son prix d'achat est connu. */
export function productMargin(p: { price: Millimes; purchasePrice: Millimes | null; purchaseDiscount: Millimes }) {
  if (p.purchasePrice === null) return null;
  const net = netCost(p.purchasePrice, p.purchaseDiscount);
  return { net, profit: p.price - net, margin: marginOf(p.price, net) };
}

/** 1250 → "12,5" ; 1000 → "10" ; −325 → "−3,25" */
export function formatPercent(bp: number): string {
  const neg = bp < 0;
  const abs = Math.abs(bp);
  const int = Math.floor(abs / 100);
  const dec = String(abs % 100).padStart(2, '0').replace(/0+$/, '');
  return `${neg ? '−' : ''}${int}${dec ? ',' + dec : ''}`;
}

/** "12,5" / "12.5" / "12,5 %" → 1250. Deux décimales au plus. null : saisie invalide. */
export function parsePercent(input: string): number | null {
  const s = input.replace(/[\s  %]/g, '');
  if (s === '') return null;
  const m = /^(\d{1,4})(?:[.,](\d{0,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** Famille : espaces superflus retirés ; vide → null. */
export function cleanFamily(s: string | null | undefined): string | null {
  const v = (s ?? '').replace(/\s+/g, ' ').trim();
  return v || null;
}
