import { useCallback, useEffect, useState } from 'react';
import { CATEGORY_COLORS, categoryLevel, defaultConsumption, formatAmount, formatQty, itemsIn, sameMeasure, smallUnit, suggestedThreshold, type Category, type CategoryColor } from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { categoriesReport } from '../lib/exports';
import { Modal } from '../components/Modal';
import { Photo } from '../components/Photo';
import { AdjustModal } from '../components/AdjustModal';
import { CategoryStockBadge } from '../components/StockBadge';
import { QtyInput, UnitSelect } from '../components/QtyInput';
import { Pager } from '../components/Pager';
import { PhotoField, type PhotoChange } from '../components/PhotoField';
import { normalize } from '../lib/text';
import { call, errorMessage } from '../lib/api';

const PAGE_SIZE = 8; // 2 lignes de 4 catégories

const COLOR_LABELS: Record<CategoryColor, string> = { olive: 'Olive', gold: 'Doré', sage: 'Sauge', sand: 'Sable', ink: 'Anthracite' };

type Filter = 'toutes' | 'bas' | 'rupture' | 'non-suivies' | 'masquees';
const FILTERS: [Filter, string][] = [['toutes', 'Toutes'], ['bas', 'Stock bas'], ['rupture', 'Rupture'], ['non-suivies', 'Stock non suivi'], ['masquees', 'Masquées']];
const matches = (c: Category, f: Filter) => f === 'toutes' || (f === 'masquees' ? !c.active : f === 'non-suivies' ? c.stock === null : categoryLevel(c) === f);

export function CategoriesScreen() {
  const s = useSession();
  const toast = useToast();
  const [edit, setEdit] = useState<Category | 'new' | null>(null);
  const [remove, setRemove] = useState<Category | null>(null);
  const [adjust, setAdjust] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const cats = s.categories;
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('toutes');
  useEffect(() => { setPage(1); }, [q, filter]);
  const filtering = q.trim() !== '' || filter !== 'toutes';
  const found = cats.filter((c) => matches(c, filter) && normalize(c.name).includes(normalize(q.trim())));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const cur = Math.min(page, pages);
  const visible = found.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE);
  const clear = () => { setQ(''); setFilter('toutes'); };

  const move = async (index: number, dir: -1 | 1) => {
    const j = index + dir;
    if (j < 0 || j >= cats.length) return;
    const ids = cats.map((c) => c.id);
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    setBusy(true);
    try {
      await call('POST', '/categories/reorder', { ids });
      await s.reloadCatalog();
      setPage(Math.floor(j / PAGE_SIZE) + 1); // suit la catégorie déplacée d'une page à l'autre
    } catch (e) {
      toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (c: Category) => {
    try {
      await call('PUT', `/categories/${c.id}`, { name: c.name, color: c.color, active: !c.active });
      toast('success', c.active ? `« ${c.name} » masquée à la vente.` : `« ${c.name} » de nouveau visible à la vente.`);
      await s.reloadCatalog();
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const sellable = (id: number) => s.products.filter((p) => p.active && p.categories.some((c) => c.categoryId === id));
  const value = (id: number) => sellable(id).reduce((n, p) => n + p.price * Math.max(0, itemsIn(p)), 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Catalogue</div>
          <h1>Matières premières</h1>
          <div className="sub">{cats.length} {cats.length > 1 ? 'matières premières' : 'matière première'} · ordre d’affichage des filtres de l’écran de vente</div>
        </div>
        <div className="actions">
          <DownloadButton build={() => categoriesReport(found, (c) => cats.indexOf(c) + 1, value, filter === 'toutes' ? null : FILTERS.find(([f]) => f === filter)![1], q)} />
          <button className="btn btn-primary" onClick={() => setEdit('new')}><Icon name="plus" size={18} />Nouvelle matière première</button>
        </div>
      </div>
      <div className="page-body">
        {s.productsLoading && !cats.length && <div className="empty"><div className="spinner" />Chargement…</div>}
        <div className="toolbar">
          <div className="search" style={{ flex: 1, maxWidth: 380, minWidth: 200 }}>
            <Icon name="search" className="lead" />
            <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} placeholder="Rechercher une matière première" aria-label="Rechercher une matière première" />
          </div>
          <div className="seg" role="group" aria-label="Filtre des matières premières">
            {FILTERS.map(([id, label]) => {
              const n = id === 'toutes' ? 0 : cats.filter((c) => matches(c, id)).length;
              return <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}{n > 0 && <span className="seg-count num">{n}</span>}</button>;
            })}
          </div>
        </div>
        {filtering && !found.length && (
          <div className="empty"><Icon name="search" size={32} /><strong>Aucune matière première trouvée</strong>
            <button className="btn btn-sm" onClick={clear}>Tout afficher</button></div>
        )}
        <div className="cat-grid">
          {visible.map((c) => {
            const i = cats.indexOf(c); // rang dans la liste complète
            return (
            <article key={c.id} className={`cat-card${c.active ? '' : ' inactive'}`} data-cat={c.color} aria-label={c.name}>
              <button className="band" onClick={() => setEdit(c)} aria-label={`Modifier ${c.name}`}><Photo src={c.imageUrl} /></button>
              <div className="body">
                <div className="name">{c.name}</div>
                <div className="cat-meta num"><span className="badge neutral">N° {i + 1}</span><span className="badge ok">{c.productCount} produit{c.productCount > 1 ? 's' : ''}</span>{!c.active && <span className="badge low"><Icon name="eyeOff" size={12} />Masquée</span>}</div>
                <div className="cell-sub">
                  {c.unit ? `En ${c.unit}` : 'À la pièce'} · {sellable(c.id).length} en vente
                  {value(c.id) > 0 && <> · produits valorisés {formatAmount(value(c.id))} TND</>}
                </div>
                <div className="cat-stock"><CategoryStockBadge c={c} />
                  {s.can('stock.write') && <button className="btn btn-sm" onClick={() => setAdjust(c)} aria-label={`Ajouter du stock à ${c.name}`}><Icon name="plus" size={14} />Stock</button>}
                </div>
              </div>
              <div className="actions">
                <button className="btn btn-sm btn-icon" disabled={busy || filtering || i === 0} onClick={() => void move(i, -1)} aria-label={`Monter ${c.name}`} title={filtering ? 'Affichez toutes les matières premières pour changer l’ordre' : 'Monter'}><Icon name="arrowLeft" size={16} /></button>
                <button className="btn btn-sm btn-icon" disabled={busy || filtering || i === cats.length - 1} onClick={() => void move(i, 1)} aria-label={`Descendre ${c.name}`} title={filtering ? 'Affichez toutes les matières premières pour changer l’ordre' : 'Descendre'}><Icon name="arrowRight" size={16} /></button>
                <span style={{ flex: 1 }} />
                <button className="btn btn-sm btn-icon" onClick={() => void toggle(c)} aria-label={c.active ? `Masquer ${c.name} à la vente` : `Afficher ${c.name} à la vente`}
                  title={c.active ? 'Masquer à la vente' : 'Afficher à la vente'}><Icon name={c.active ? 'eye' : 'eyeOff'} size={16} /></button>
                <button className="btn btn-sm" onClick={() => setEdit(c)}><Icon name="edit" size={16} />Modifier</button>
                <button className="btn btn-sm btn-icon btn-danger" onClick={() => setRemove(c)} aria-label={`Supprimer ${c.name}`} title="Supprimer"><Icon name="trash" size={16} /></button>
              </div>
            </article>
            );
          })}
          {!filtering && visible.length < PAGE_SIZE && <button className="cat-card new" onClick={() => setEdit('new')}><Icon name="plus" size={28} />Ajouter une matière première</button>}
        </div>
        {found.length > 0 && <Pager page={cur} pages={pages} total={found.length} pageSize={PAGE_SIZE} onChange={setPage} label="matières premières" />}
      </div>
      {edit && <CategoryForm category={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={async () => {
        const created = edit === 'new';
        setEdit(null);
        if (created) clear();
        await s.reloadCatalog();
        if (created) setPage(Math.floor(cats.length / PAGE_SIZE) + 1); // une nouvelle catégorie est placée en dernier
      }} />}
      {adjust && <AdjustModal target={{ category: adjust }} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); void s.reloadCatalog(); }} />}
      {remove && <DeleteCategory category={remove} onClose={() => setRemove(null)} onDone={async () => { setRemove(null); await s.reloadCatalog(); }} />}
    </div>
  );
}

function CategoryForm({ category, onClose, onSaved }: { category: Category | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const s = useSession();
  const [name, setName] = useState(category?.name ?? '');
  const [unit, setUnit] = useState<string | null>(category?.unit ?? null);
  const [applyUnit, setApplyUnit] = useState(true);
  const canStock = s.can('stock.write');
  const [track, setTrack] = useState(!!category && category.stock !== null);
  const [stock, setStock] = useState<number | null>(category?.stock ?? null);
  // Premier stock : seuil proposé (20 %) tant qu'il n'est pas saisi.
  const [typedThreshold, setThreshold] = useState<number | null | undefined>(category && category.stock !== null ? category.lowStockThreshold : undefined);
  const threshold = typedThreshold !== undefined ? typedThreshold : stock === null ? 0 : suggestedThreshold(stock);
  const converted = !!category && !sameMeasure(category.unit, unit);
  const changeUnit = (u: string | null) => {
    setUnit(u);
    if (sameMeasure(u, unit)) return;
    // Autre mesure (pièces → grammes) : le stock se ressaisit.
    const original = !!category && sameMeasure(u, category.unit);
    setStock(original ? category.stock : null);
    setThreshold(original && category.stock !== null ? category.lowStockThreshold : undefined);
    if (u !== null) setTrack(true);
  };
  // Produits de la catégorie qui ne consomment encore rien : quantité lue dans leur contenance (« 250 g »).
  const idle = category && (unit !== null || track) ? s.products.filter((p) => p.categories.some((c) => c.categoryId === category.id && (converted || c.quantity === 0))) : [];
  const readable = idle.filter((p) => defaultConsumption(unit, p.variant ?? '', p.name)).length;
  const [color, setColor] = useState<CategoryColor>(category?.color ?? 'olive');
  const [active, setActive] = useState(category?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState<PhotoChange>({ kind: 'keep' });
  const [photoBusy, setPhotoBusy] = useState(false);
  const onPhotoBusy = useCallback((b: boolean) => setPhotoBusy(b), []);
  const save = async () => {
    if (!name.trim()) return setError('Le nom est obligatoire.');
    if (unit === '') return setError('Écrivez le nom de l’unité (sachet, portion…).');
    if (canStock && track && (stock === null || threshold === null)) return setError('Indiquez le stock de la matière première et le seuil d’alerte (0 possible).');
    if (photoBusy) return setError('Patientez : la photo est en cours d’envoi.');
    setBusy(true);
    setError('');
    try {
      const body = {
        name: name.trim(), color, active, unit: unit?.trim() || null, applyUnit: applyUnit && readable > 0,
        // Envoyé seulement s'il a changé : une vente faite entre-temps sur un autre poste n'est pas effacée.
        ...(canStock && (converted || (track ? stock : null) !== (category?.stock ?? null)) ? { stock: track ? stock : null } : {}),
        ...(threshold !== null ? { lowStockThreshold: threshold } : {}),
        ...(photo.kind === 'new' ? { photoUploadId: photo.uploadId } : photo.kind === 'remove' ? { removePhoto: true } : {}),
      };
      if (category) await call('PUT', `/categories/${category.id}`, body);
      else await call('POST', '/categories', body);
      toast('success', category ? 'Matière première modifiée.' : `Matière première « ${name.trim()} » créée.`);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={category ? `Modifier « ${category.name} »` : 'Nouvelle matière première'} onClose={onClose} locked={busy} wide
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy || photoBusy} onClick={() => void save()}><Icon name="check" size={18} />{photoBusy ? 'Envoi de la photo…' : 'Enregistrer'}</button></>}>
      <label className="field"><span>Nom</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} data-autofocus onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      </label>
      <div className="unit-box">
        <div className="grid-3">
          <div className="field"><span>Unité</span><UnitSelect value={unit} onChange={changeUnit} /></div>
          {canStock && track && <label className="field"><span>Stock de la matière première</span><QtyInput value={stock} unit={unit} onChange={setStock} aria-label="Stock de la matière première" /></label>}
          {canStock && track && <label className="field"><span>Alerte stock bas à partir de</span><QtyInput value={threshold} unit={unit} onChange={setThreshold} aria-label="Seuil de la matière première" /></label>}
        </div>
        {canStock && <label className="check"><input type="checkbox" checked={track} onChange={(e) => setTrack(e.target.checked)} />Cette matière première a son propre stock</label>}
        <span className="field-hint">{track ? 'Chaque produit vendu retire de ce stock la quantité indiquée dans sa fiche.' : 'Sans stock de matière première, seul le stock de chaque produit baisse à la vente.'}</span>
        {converted && !!category?.stock && <span className="field-hint">L’unité change : ressaisissez le stock ({formatQty(category.stock, category.unit)} avant).</span>}
        {idle.length > 0 && (readable > 0 ? (
          <label className="check"><input type="checkbox" checked={applyUnit} onChange={(e) => setApplyUnit(e.target.checked)} />
            <span>Remplir aussi la quantité consommée de {readable} produit{readable > 1 ? 's' : ''} déjà dans la matière première ({['g', 'ml'].includes(smallUnit(unit) ?? '') ? 'lue dans la fiche : « 250 g » → 250 g' : '1 par article vendu'}).
              {idle.length > readable && ` ${idle.length - readable} sans contenance lisible : à remplir dans leur fiche.`}</span>
          </label>
        ) : <span className="field-hint">Indiquez la quantité consommée dans la fiche de chaque produit de la matière première.</span>)}
      </div>
      <PhotoField label="Photo de la matière première" current={category?.imageUrl ?? null} onChange={setPhoto} onBusy={onPhotoBusy} />
      <div className="field">
        <span>Teinte (charte Jar’Monie)</span>
        <div className="swatches" role="group" aria-label="Teinte">
          {CATEGORY_COLORS.map((c) => (
            <button key={c} className="swatch" data-cat={c} aria-pressed={color === c} onClick={() => setColor(c)}>
              <span className="s" />{COLOR_LABELS[c]}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>Aperçu sur l’écran de vente</span>
        <div className="cat-preview">
          <div className="product" data-cat={color} aria-hidden="true">
            <div className="product-media"><Photo src={category?.imageUrl ?? null} /></div>
            <div className="product-body"><span className="product-name">{name || 'Produit'}</span><span className="product-variant">250 g</span></div>
          </div>
          <span className="chip" data-cat={color} aria-hidden="true"><span className="cat-dot" />{name || 'Matière première'}</span>
        </div>
      </div>
      <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Visible dans les filtres de l’écran de vente</label>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

function DeleteCategory({ category, onClose, onDone }: { category: Category; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [error, setError] = useState('');
  const del = async () => {
    try {
      await call('DELETE', `/categories/${category.id}`);
      toast('success', `Matière première « ${category.name} » supprimée.`);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Supprimer « ${category.name} » ?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-danger" data-autofocus disabled={category.productCount > 0} onClick={() => void del()}><Icon name="trash" size={18} />Supprimer</button></>}>
      {category.productCount > 0 ? (
        <div className="notice warning"><Icon name="alert" /><div><strong>Matière première utilisée</strong>
          Elle contient {category.productCount} produit{category.productCount > 1 ? 's' : ''}. Déplacez-les vers une autre matière première (écran Produits) ou masquez-la plutôt que de la supprimer.</div></div>
      ) : (
        <p style={{ margin: 0 }}>Cette matière première ne contient aucun produit. La suppression est définitive.</p>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
