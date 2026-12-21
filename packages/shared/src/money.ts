/**
 * Montants en dinars tunisiens (TND), stockés en millimes entiers (1 TND = 1000 millimes).
 * Aucun calcul n'utilise de nombres flottants pour les montants.
 */
export type Millimes = number;

export const MILLIMES_PER_DINAR = 1000;

function assertMillimes(m: number): void {
  if (!Number.isSafeInteger(m)) throw new RangeError(`Montant invalide (millimes entiers attendus) : ${m}`);
}

const NNBSP = ' '; // espace fine insécable (séparateur de milliers en français)

/** 12500 → "12,500" ; 1234500 → "1 234,500" */
export function formatAmount(m: Millimes): string {
  assertMillimes(m);
  const neg = m < 0;
  const abs = Math.abs(m);
  const dinars = Math.floor(abs / MILLIMES_PER_DINAR);
  const mill = abs % MILLIMES_PER_DINAR;
  const grouped = String(dinars).replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP);
  return `${neg ? '−' : ''}${grouped},${String(mill).padStart(3, '0')}`;
}

/** 12500 → "12,500 TND" */
export function formatTND(m: Millimes): string {
  return `${formatAmount(m)}${' '}TND`;
}

/**
 * Convertit une saisie utilisateur en millimes, sans flottant.
 * Accepte "12", "12,5", "12.500", "1 234,250". Refuse plus de 3 décimales.
 * Retourne null si la saisie est invalide.
 */
export function parseTND(input: string): Millimes | null {
  const s = input.replace(/[\s  ]/g, '').replace(/TND|DT/gi, '');
  if (s === '') return null;
  const match = /^(\d{1,9})(?:[.,](\d{0,3}))?$/.exec(s);
  if (!match) return null;
  const dinars = Number(match[1]);
  const frac = (match[2] ?? '').padEnd(3, '0');
  return dinars * MILLIMES_PER_DINAR + Number(frac);
}

export type Discount =
  | { type: 'none' }
  | { type: 'percent'; value: number } // pourcentage entier 0–100
  | { type: 'amount'; value: Millimes }
  /** Ticket de réduction remis par le client : pourcentage fixé dans les réglages de la boutique. */
  | { type: 'coupon'; value: number }
  /** Club : points convertis en remise (3 DT par tranche de 100 DT d'achats). */
  | { type: 'points'; value: Millimes }
  /** Club : récompense validée par le responsable, en dinars (montant) ou en pour cent (pourcentage). */
  | { type: 'reward'; rewardId: number; mode: 'montant' | 'pourcentage'; value: number };

export interface PricedLine {
  unitPrice: Millimes;
  quantity: number;
}

export interface Totals {
  subtotal: Millimes;
  discount: Millimes;
  total: Millimes;
  /** Remise exprimée en pourcentage du sous-total, en centièmes de % (ex. 1050 = 10,50 %). */
  discountBasisPoints: number;
}

/** Arrondi au millime le plus proche (demi vers le haut), en entiers uniquement. */
function percentOf(amount: Millimes, percent: number): Millimes {
  return Math.floor((amount * percent + 50) / 100);
}

export function computeTotals(lines: PricedLine[], discount: Discount): Totals {
  let subtotal = 0;
  for (const l of lines) {
    assertMillimes(l.unitPrice);
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) throw new RangeError('Quantité invalide');
    subtotal += l.unitPrice * l.quantity;
  }
  assertMillimes(subtotal);
  let d = 0;
  if (discount.type === 'percent' || discount.type === 'coupon' || (discount.type === 'reward' && discount.mode === 'pourcentage')) {
    if (!Number.isInteger(discount.value) || discount.value < 0 || discount.value > 100) {
      throw new RangeError('Pourcentage de remise invalide');
    }
    d = percentOf(subtotal, discount.value);
  } else if (discount.type !== 'none') {
    assertMillimes(discount.value);
    if (discount.value < 0) throw new RangeError('Remise négative');
    d = Math.min(discount.value, subtotal);
  }
  const discountBasisPoints = subtotal === 0 ? 0 : Math.ceil((d * 10000) / subtotal);
  return { subtotal, discount: d, total: subtotal - d, discountBasisPoints };
}
