import { categoryLevel, contentFromVariant, defaultConsumption, drawTarget, formatQty, itemsFromCategory, itemsIn, sameMeasure, smallUnit, unitFromVariant, type Category, type Product } from '@jarmonie/shared';
import { Icon } from './Icon';
import { QtyInput } from './QtyInput';

/**
 * Catégorie choisie dans la fiche produit. undefined : valeur proposée automatiquement ; quantity null : saisie vide ou invalide.
 * unit et stock ne sont enregistrés que si la catégorie n'en a pas encore.
 */
export interface PickedCategory { categoryId: number; quantity?: number | null; unit?: string | null; stock?: number | null }

/** Unité et stock encore à définir : la fiche produit peut les renseigner. */
const open = (c: Category) => c.unit === null && c.stock === null;

/** Valeurs affichées pour une catégorie choisie, propositions comprises. */
export function resolve(l: PickedCategory, c: Category, variant: string, name: string) {
  const suggested = open(c) ? unitFromVariant(variant) ?? unitFromVariant(name) : smallUnit(c.unit);
  // Quantité déjà enregistrée sans unité : l'unité reste celle de la catégorie tant qu'on n'en choisit pas une.
  const unit = l.unit !== undefined ? l.unit : l.quantity !== undefined ? smallUnit(c.unit) : suggested;
  const quantity = l.quantity !== undefined ? l.quantity : defaultConsumption(unit, variant, name);
  return { unit, quantity };
}

/** Ligne à envoyer au serveur. */
export function toLink(l: PickedCategory, c: Category, variant: string, name: string) {
  const { unit, quantity } = resolve(l, c, variant, name);
  return {
    categoryId: c.id, quantity,
    ...(open(c) && unit !== null ? { unit } : {}),
    ...(c.stock === null && l.stock !== undefined && l.stock !== null ? { stock: l.stock } : {}),
  };
}

const unitName = (u: string | null) => u ?? 'pièce';
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

/** Stock d'une catégorie avant et après l'enregistrement. take : quantité prélevée (négative : rendue) ; null : catégorie non suivie. */
export function stockEffect(l: PickedCategory, c: Category, quantity: number | null, product: Product | null, after: { items: number; draw: boolean }) {
  const stock = c.stock ?? l.stock ?? null;
  if (stock === null) return null;
  const link = product?.categories.find((x) => x.categoryId === c.id);
  const before = product && link ? { items: itemsIn(product), draw: product.drawOnStock && product.trackStock, quantity: link.quantity, drawn: link.drawn } : null;
  const take = drawTarget(before, { ...after, quantity: quantity ?? 0 }) - (link?.drawn ?? 0);
  return { stock, take, left: stock - take };
}

/** Choix de plusieurs catégories et, pour chacune, de l'unité et de la quantité retirée de son stock par article vendu. */
export function CategoryPicker({ categories, value, onChange, variant, name, trackStock, canStock, product, items, draw, onDraw }: {
  categories: Category[]; value: PickedCategory[]; onChange: (v: PickedCategory[]) => void;
  variant: string; name: string; trackStock: boolean; canStock: boolean;
  /** Produit modifié ; null : nouveau. */
  product: Product | null;
  /** Articles en stock après l'enregistrement. */
  items: number;
  /** Prélever à l'entrée en stock (true) ou à chaque vente (false). */
  draw: boolean; onDraw: (v: boolean) => void;
}) {
  const picked = value.flatMap((l) => { const c = categories.find((x) => x.id === l.categoryId); return c ? [{ l, c, ...resolve(l, c, variant, name) }] : []; });
  const toggle = (id: number) => onChange(value.some((l) => l.categoryId === id) ? value.filter((l) => l.categoryId !== id) : [...value, { categoryId: id }]);
  const patch = (id: number, p: Partial<PickedCategory>) => onChange(value.map((x) => (x.categoryId === id ? { ...x, ...p } : x)));
  const used = picked.filter((x) => x.quantity);
  const drawing = draw && trackStock;
  const list = (n: number) => used.map((x) => `${formatQty(x.quantity! * n, x.unit)}${x.unit ? '' : x.quantity! * n > 1 ? ' pièces' : ' pièce'} de ${x.c.name}`).join(' + ');

  return (
    <section className="cat-box" aria-label="Matières premières et consommation">
      <header className="spread">
        <div><strong>Matières premières et consommation</strong><div className="field-hint">Touchez toutes les matières premières utilisées par ce produit.</div></div>
        <span className={`badge ${picked.length ? 'ok' : 'neutral'}`}>{picked.length} choisie{picked.length > 1 ? 's' : ''}</span>
      </header>
      <div className="cat-picks" role="group" aria-label="Matières premières du produit">
        {categories.map((c) => {
          const on = value.some((l) => l.categoryId === c.id);
          return (
            <button key={c.id} type="button" className="chip" data-cat={c.color} aria-pressed={on} onClick={() => toggle(c.id)}>
              {on ? <Icon name="check" size={14} /> : <span className="cat-dot" aria-hidden="true" />}{c.name}
            </button>
          );
        })}
        {!categories.length && <span className="field-hint">Aucune matière première : créez-en une dans l’écran Matières premières.</span>}
      </div>
      {picked.length > 0 && (
        <div className="cat-uses">
          <div className="cat-use head" aria-hidden="true"><span>Matière première</span><span>Consommé par article</span><span>Stock de la matière première</span><span /></div>
          {picked.map(({ l, c, unit, quantity }, i) => {
            const units = open(c) ? ['g', 'kg', 'ml', 'L', null] : smallUnit(c.unit) === 'g' ? ['g', 'kg'] : smallUnit(c.unit) === 'ml' ? ['ml', 'L'] : [c.unit];
            const possible = quantity ? itemsFromCategory(c.stock ?? l.stock, quantity) : Infinity;
            const effect = stockEffect(l, c, quantity, product, { items, draw: drawing });
            const changeUnit = (u: string | null) => patch(c.id, sameMeasure(u, unit)
              ? { unit: u, quantity }
              // Autre mesure : la quantité est relue dans la contenance, sinon à saisir ; le stock aussi.
              : { unit: u, quantity: u === null ? 1 : contentFromVariant(variant, u) ?? contentFromVariant(name, u), stock: undefined });
            return (
              <div key={c.id} className="cat-use" data-cat={c.color} role="group" aria-label={c.name}>
                <div className="cat-use-name"><span className="cat-dot" /><span><span className="cell-title">{c.name}</span>{i === 0 && picked.length > 1 && <span className="cell-sub">Principale</span>}</span></div>
                <div className="input-group">
                  <QtyInput value={quantity} unit={unit} hideUnit onChange={(v) => patch(c.id, { quantity: v, unit })} aria-label={`Consommé de ${c.name}`} placeholder="0" />
                  <select className="select" value={unit ?? ''} disabled={units.length === 1} aria-label={`Unité de ${c.name}`} onChange={(e) => changeUnit(e.target.value || null)}>
                    {units.map((u) => <option key={u ?? ''} value={u ?? ''}>{unitName(u)}</option>)}
                  </select>
                </div>
                <div className="cat-use-stock">
                  {c.stock !== null
                    ? <b className={categoryLevel(c) === 'rupture' ? 'text-danger' : undefined}>{formatQty(c.stock, c.unit)}{c.unit ? '' : ` pièce${c.stock > 1 ? 's' : ''}`}</b>
                    : canStock
                      ? <QtyInput value={l.stock ?? null} unit={open(c) ? unit : c.unit} onChange={(v) => patch(c.id, { stock: v, unit, quantity })} aria-label={`Stock de ${c.name}`} placeholder="Non suivi" />
                      : <span className="field-hint">Non suivi</span>}
                  {effect && effect.take !== 0 ? (effect.left < 0
                    ? <span className="field-error" role="alert">Il faut {formatQty(effect.take, c.stock === null ? unit : c.unit)} pour {plural(items, 'article')}{!product && quantity ? ` · ${Math.floor(effect.stock / quantity)} au maximum` : ''}</span>
                    : <span className="stock-after num"><Icon name="arrowRight" size={14} />{formatQty(effect.left, c.stock === null ? unit : c.unit)} après enregistrement</span>)
                  : Number.isFinite(possible) && <span className="field-hint">{possible > 0 ? `De quoi vendre ${possible} article${possible > 1 ? 's' : ''}` : 'Pas assez pour un article'}</span>}
                </div>
                <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => toggle(c.id)} title="Retirer" aria-label={`Retirer ${c.name}`}><Icon name="x" size={16} /></button>
              </div>
            );
          })}
        </div>
      )}
      {(used.length > 0 || picked.some(({ c }) => open(c))) && (
        <footer className="cat-sum" role="status">
          {used.length > 0 && trackStock && (
            <div className="cat-when">
              <strong id="cat-when">Quand retirer du stock des matières premières ?</strong>
              <div className="seg" role="group" aria-labelledby="cat-when">
                <button type="button" aria-pressed={draw} onClick={() => onDraw(true)}>À l’entrée en stock</button>
                <button type="button" aria-pressed={!draw} onClick={() => onDraw(false)}>À chaque vente</button>
              </div>
            </div>
          )}
          {used.length > 0 && <span><Icon name="info" size={16} />{drawing
            ? `${items > 0 ? `${plural(items, 'article')} en stock : ${list(items)}` : `Chaque article ajouté au stock utilise ${list(1)}`}. Une vente retire ensuite 1 article du produit.`
            : `Chaque vente retire ${list(1)}${trackStock ? ' + 1 article du produit' : ''}.`}</span>}
          {picked.some(({ c, unit }) => open(c) && unit !== null) && <span className="field-hint">L’unité et le stock saisis ici seront enregistrés dans la matière première, pour tous ses produits.</span>}
        </footer>
      )}
    </section>
  );
}
