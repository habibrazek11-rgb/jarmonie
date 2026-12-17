/**
 * Unités de stock. Les quantités sont des entiers : kg est compté en grammes et L en millilitres, aucun flottant.
 * null : produit compté à la pièce. Toute autre unité (sachet, portion…) est comptée en entiers.
 */
export const UNITS = ['g', 'kg', 'ml', 'L'] as const;
export const UNIT_LABELS: Record<(typeof UNITS)[number], string> = { g: 'Gramme (g)', kg: 'Kilogramme (kg)', ml: 'Millilitre (ml)', L: 'Litre (L)' };

const NNBSP = ' '; // espace fine insécable (séparateur de milliers en français)
const isLarge = (unit: string | null) => unit === 'kg' || unit === 'L';
const base = (unit: string | null) => (unit === 'kg' ? 'g' : unit === 'L' ? 'ml' : unit);

/** Unité des petites quantités : g pour kg, ml pour L. */
export const smallUnit = base;

/** g et kg (ou ml et L) comptent la même chose : passer de l'un à l'autre ne change pas la quantité enregistrée. */
export const sameMeasure = (a: string | null, b: string | null) => base(a) === base(b);

/** Nombre seul : 2500 en g → "2 500" ; 2500 en kg → "2,5". */
function digits(n: number, unit: string | null, separator: string): string {
  const abs = Math.abs(n);
  const whole = isLarge(unit) ? Math.floor(abs / 1000) : abs;
  const frac = isLarge(unit) ? String(abs % 1000).padStart(3, '0').replace(/0+$/, '') : '';
  return `${n < 0 ? '−' : ''}${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, separator)}${frac ? ',' + frac : ''}`;
}

/** 2500 en g → "2 500 g" ; 2500 en kg → "2,5 kg" ; 12 à la pièce → "12". */
export const formatQty = (n: number, unit: string | null) => digits(n, unit, NNBSP) + (unit ? ` ${unit}` : '');
/** Valeur à mettre dans un champ de saisie (sans unité ni séparateur de milliers). */
export const qtyInput = (n: number, unit: string | null) => digits(n, unit, '');

/** Saisie → quantité entière. "1,25" en kg → 1250. Décimales refusées hors kg et L. null si la saisie est invalide. */
export function parseQty(input: string, unit: string | null): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(input.replace(/\s/g, ''));
  if (!m || (m[2] && !isLarge(unit))) return null;
  const n = isLarge(unit) ? Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0')) : Number(m[1]);
  return n <= 1_000_000_000 ? n : null;
}

/** Unité lue dans une contenance : « 250 g » → g, « 1 L » → L, « 25 cl » → ml. null : aucune. */
export function unitFromVariant(text: string): (typeof UNITS)[number] | null {
  const u = /\d\s*(kg|g|ml|cl|l)\b/i.exec(text)?.[1]?.toLowerCase();
  return !u ? null : u === 'l' ? 'L' : u === 'cl' ? 'ml' : (u as 'g' | 'kg' | 'ml');
}

/** Contenance lue dans la variante : "250 g" → 250, "0,5 L" → 500. null si elle n'est pas du même type que l'unité. */
export function contentFromVariant(variant: string, unit: string | null): number | null {
  const m = /(\d+)(?:[.,](\d{1,3}))?\s*(kg|g|ml|cl|l)\b/i.exec(variant);
  if (!m) return null;
  const u = m[3]!.toLowerCase();
  if (base(unit) !== (u === 'kg' || u === 'g' ? 'g' : 'ml')) return null;
  const factor = u === 'kg' || u === 'l' ? 1000 : u === 'cl' ? 10 : 1;
  const n = ((Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'))) * factor) / 1000;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Quantité proposée par article vendu : la contenance pour un poids ou un volume, 1 sinon. null : contenance illisible. */
export const defaultConsumption = (unit: string | null, variant: string, name: string): number | null =>
  ((UNITS as readonly string[]).includes(unit ?? '') ? contentFromVariant(variant, unit) ?? contentFromVariant(name, unit) : 1);

/** Seuil d'alerte proposé pour un premier stock : 20 %, arrondi. */
export const suggestedThreshold = (stock: number) => Math.round(stock / 5);

/** Niveau du stock d'une catégorie ; « ok » si elle n'est pas suivie. Rupture aussi quand il ne reste plus de quoi vendre un seul article. */
export const categoryLevel = (c: { stock: number | null; lowStockThreshold: number; smallestUse: number | null }): 'ok' | 'bas' | 'rupture' =>
  (c.stock === null ? 'ok' : c.stock <= 0 || c.stock < (c.smallestUse ?? 0) ? 'rupture' : c.stock <= c.lowStockThreshold ? 'bas' : 'ok');

/** Rupture : plus de quoi vendre un seul article. `stock` permet de tenir compte du panier en cours. */
export function stockLevel(p: { stock: number; unitQuantity: number; lowStockThreshold: number }, stock = p.stock): 'ok' | 'bas' | 'rupture' {
  return stock < p.unitQuantity ? 'rupture' : stock <= p.lowStockThreshold ? 'bas' : 'ok';
}

interface Consumer { categories: { categoryId: number; quantity: number; drawn?: number }[] }
/**
 * Articles possibles avec le stock d'une catégorie (Infinity si elle n'est pas suivie). `taken` : quantité déjà réservée par le panier ;
 * `drawn` : quantité déjà prélevée pour les articles en stock du produit.
 */
export const itemsFromCategory = (stock: number | null | undefined, quantity: number, taken = 0, drawn = 0) =>
  (stock === null || stock === undefined || quantity <= 0 ? Infinity : Math.floor((Math.max(0, stock - taken) + drawn) / quantity));

/**
 * Quantité d'une catégorie contenue dans les articles en stock d'un produit, après sa création ou sa modification (before : null à la création).
 * Des articles qui n'ont jamais été prélevés ne le deviennent pas par une simple modification de la fiche.
 */
export function drawTarget(
  before: { items: number; quantity: number; drawn: number; draw: boolean } | null,
  after: { items: number; quantity: number; draw: boolean },
): number {
  if (!after.draw || after.quantity <= 0) return 0;
  if (!before || !before.draw || before.quantity <= 0) return after.items * after.quantity;
  const made = Math.floor(before.drawn / before.quantity);
  return (made > 0 && after.items !== before.items ? after.items : Math.min(made, after.items)) * after.quantity;
}

/** Articles vendables : limités par le stock du produit et par celui de chaque catégorie consommée. Infinity : rien n'est suivi. */
export function itemsPossible(
  p: Consumer & { stock: number; unitQuantity: number; trackStock: boolean },
  categoryStock: ReadonlyMap<number, number | null>, taken?: ReadonlyMap<number, number>,
): number {
  return Math.min(p.trackStock ? itemsIn(p) : Infinity,
    ...p.categories.map((l) => itemsFromCategory(categoryStock.get(l.categoryId), l.quantity, taken?.get(l.categoryId), l.drawn)));
}

/** Quantité retirée du stock de chaque catégorie par des lignes de vente (une par produit), sans ce qui a déjà été prélevé. */
export function categoryUse(lines: { product: Consumer; qty: number }[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const { product, qty } of lines) for (const l of product.categories) if (l.quantity > 0) m.set(l.categoryId, (m.get(l.categoryId) ?? 0) + Math.max(0, l.quantity * qty - (l.drawn ?? 0)));
  return m;
}

/** Nombre d'articles entiers vendables avec le stock du produit. */
export const itemsIn = (p: { stock: number; unitQuantity: number }) => Math.floor(p.stock / p.unitQuantity);
