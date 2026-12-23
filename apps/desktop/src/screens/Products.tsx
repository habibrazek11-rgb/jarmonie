import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cleanFamily, contentFromVariant, formatAmount, formatPercent, formatQty, itemsIn, productMargin, sameMeasure, UNITS, type Product } from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { productsReport } from '../lib/exports';
import { Photo } from '../components/Photo';
import { Modal } from '../components/Modal';
import { QtyInput, UnitSelect } from '../components/QtyInput';
import { CategoryPicker, stockEffect, toLink, type PickedCategory } from '../components/CategoryPicker';
import { StockBadge } from '../components/StockBadge';
import { call, errorMessage } from '../lib/api';
import { Pager } from '../components/Pager';
import { DeleteProduct, ProductProfile } from '../components/ProductProfile';
import { PhotoField, type PhotoChange } from '../components/PhotoField';
import { normalizeScan } from '../lib/useScanner';
import { normalize } from '../lib/text';
import { PricingFields, pricingError, type Pricing } from '../components/PricingFields';
import { FamiliesModal, familiesOf } from '../components/Families';

const PAGE_SIZE = 12; // 3 lignes de 4 produits

type Filter = 'tous' | 'a-definir' | 'inactifs';

export function ProductsScreen() {
  const s = useSession();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('tous');
  const [family, setFamily] = useState<string | null>(null);
  const [modal, setModal] = useState<{ kind: 'edit'; product: Product | null } | { kind: 'profile' | 'delete'; product: Product } | { kind: 'families' } | null>(null);
  const close = () => setModal(null);
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [q, filter, family]);
  const families = useMemo(() => familiesOf(s.products), [s.products]);
  // Famille renommée ou retirée : le filtre ne garde pas un nom disparu.
  useEffect(() => { if (family && !families.some((f) => f.name === family)) setFamily(null); }, [families, family]);
  const toDefine = s.products.filter((p) => p.price <= 0 && p.active).length;

  const list = useMemo(() => {
    const n = normalize(q.trim());
    return s.products.filter((p) => {
      if (filter === 'a-definir' && !(p.price <= 0 && p.active)) return false;
      if (filter === 'inactifs' && p.active) return false;
      if (filter === 'tous' && !p.active) return false;
      if (family && p.family !== family) return false;
      return !n || normalize(`${p.name} ${p.variant ?? ''} ${p.family ?? ''} ${p.sku} ${p.barcode ?? ''}`).includes(n);
    });
  }, [s.products, q, filter, family]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const cur = Math.min(page, pages);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Catalogue</div>
          <h1>Produits</h1>
          <div className="sub">{s.products.filter((p) => p.active).length} produits actifs · prix en TND</div>
        </div>
        <div className="actions">
          <DownloadButton build={() => productsReport(list, [{ tous: 'actifs', 'a-definir': 'prix à définir', inactifs: 'inactifs' }[filter], family && `famille ${family}`].filter(Boolean).join(' · '), q)} />
          <button className="btn" onClick={() => setModal({ kind: 'families' })}><Icon name="tag" size={18} />Familles</button>
          <button className="btn btn-primary" onClick={() => setModal({ kind: 'edit', product: null })}><Icon name="plus" size={18} />Nouveau produit</button>
        </div>
      </div>
      <div className="page-body">
        {toDefine > 0 && (
          <div className="notice warning" style={{ marginBottom: 14 }}>
            <Icon name="tag" />
            <div><strong>{toDefine} produit{toDefine > 1 ? 's' : ''} sans prix</strong>Ils restent invendables en caisse tant qu’un prix n’est pas saisi.</div>
            <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setFilter('a-definir')}>Afficher</button>
          </div>
        )}
        <div className="toolbar">
          <div className="search" style={{ flex: 1, maxWidth: 420 }}>
            <Icon name="search" className="lead" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, famille, référence ou code-barres" aria-label="Filtrer les produits" />
          </div>
          {families.length > 0 && (
            <select className="select" style={{ width: 'auto', minWidth: 180 }} value={family ?? ''} onChange={(e) => setFamily(e.target.value || null)} aria-label="Famille">
              <option value="">Toutes les familles</option>
              {families.map((f) => <option key={f.name} value={f.name}>{f.name} ({f.count})</option>)}
            </select>
          )}
          <div className="seg" role="group" aria-label="Filtre">
            <button aria-pressed={filter === 'tous'} onClick={() => setFilter('tous')}>Actifs</button>
            <button aria-pressed={filter === 'a-definir'} onClick={() => setFilter('a-definir')}>Prix à définir</button>
            <button aria-pressed={filter === 'inactifs'} onClick={() => setFilter('inactifs')}>Inactifs</button>
          </div>
        </div>
        <div className="admin-grid">
          {list.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE).map((p) => (
            <article key={p.id} className={`admin-card${p.active ? '' : ' inactive'}`} data-cat={p.categoryColor ?? undefined}>
              <button className="admin-card-main" onClick={() => setModal({ kind: 'profile', product: p })} aria-label={`Profil de ${p.name} ${p.variant ?? ''}`}>
                <div className="product-media">
                  <Photo src={p.imageUrl} />
                  {!p.active && <span className="badge neutral admin-flag">Inactif</span>}
                </div>
                <div className="admin-card-body">
                  {p.family && <span className="family-tag"><Icon name="tag" size={12} />{p.family}</span>}
                  <span className="cell-title">{p.name}</span>
                  <span className="cell-sub">{[p.variant, p.sku].filter(Boolean).join(' · ')}</span>
                  <span className="cell-sub admin-meta">
                    <span className="cat-dot" />{p.categories.map((c) => c.name).join(' + ') || 'Sans matière première'}
                    {p.barcode && <><Icon name="barcode" size={13} /><span className="num">{p.barcode}</span></>}
                  </span>
                  <div className="product-foot">
                    {p.price > 0 ? <span className="product-price money">{formatAmount(p.price)}<MarginHint p={p} /></span>
                      : <span className="badge low"><Icon name="tag" size={12} />Prix à définir</span>}
                    <StockBadge p={p} />
                  </div>
                </div>
              </button>
              <div className="admin-card-actions">
                <button className="btn btn-sm" onClick={() => setModal({ kind: 'profile', product: p })}><Icon name="eye" size={16} />Profil</button>
                <button className="btn btn-sm" onClick={() => setModal({ kind: 'edit', product: p })}><Icon name="edit" size={16} />Modifier</button>
                <button className="btn btn-sm btn-icon btn-danger" onClick={() => setModal({ kind: 'delete', product: p })} aria-label={`Supprimer ${p.name} ${p.variant ?? ''}`} title="Supprimer"><Icon name="trash" size={16} /></button>
              </div>
            </article>
          ))}
          {!list.length && <div className="empty">Aucun produit.</div>}
        </div>
        {list.length > 0 && <Pager page={cur} pages={pages} total={list.length} pageSize={PAGE_SIZE} onChange={setPage} />}
      </div>
      {modal?.kind === 'edit' && <ProductForm product={modal.product} onClose={close} onDelete={() => modal.product && setModal({ kind: 'delete', product: modal.product })} />}
      {modal?.kind === 'profile' && (
        <ProductProfile product={modal.product} onClose={close}
          onEdit={() => setModal({ kind: 'edit', product: modal.product })} onDelete={() => setModal({ kind: 'delete', product: modal.product })} />
      )}
      {modal?.kind === 'delete' && <DeleteProduct product={modal.product} onClose={close} onDone={close} />}
      {modal?.kind === 'families' && <FamiliesModal onClose={close} />}
    </div>
  );
}

/** Marge du produit sous son prix, quand son prix d'achat est connu. */
function MarginHint({ p }: { p: Product }) {
  const m = productMargin(p);
  if (!m || m.margin === null) return null;
  return <small className={`margin-hint num${m.profit < 0 ? ' text-danger' : ''}`} title={`Prix d’achat net ${formatAmount(m.net)} TND · bénéfice ${formatAmount(m.profit)} TND`}>marge {formatPercent(m.margin)} %</small>;
}

function ProductForm({ product, onClose, onDelete }: { product: Product | null; onClose: () => void; onDelete: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [f, setF] = useState({
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    name: product?.name ?? '',
    variant: product?.variant ?? '',
    categories: (product?.categories ?? []).map(({ categoryId, quantity }) => ({ categoryId, quantity })) as PickedCategory[],
    family: product?.family ?? '',
    trackStock: product?.trackStock ?? true,
    drawOnStock: product?.drawOnStock ?? true,
    unit: product?.unit ?? null as string | null,
    active: product?.active ?? true,
    initialStock: 0 as number | null,
  });
  // Quantité par article et seuil : proposés à partir de la contenance (« 250 g ») tant qu'ils ne sont pas saisis à la main.
  const [content, setContent] = useState<number | null | undefined>(product?.unit ? product.unitQuantity : undefined);
  const [threshold, setThreshold] = useState<number | null | undefined>(product ? product.lowStockThreshold : undefined);
  const perItem = f.unit === null ? 1 : content !== undefined ? content : contentFromVariant(f.variant, f.unit) ?? contentFromVariant(f.name, f.unit);
  const lowStock = threshold !== undefined ? threshold
    : perItem === null ? null : (product ? Math.ceil(product.lowStockThreshold / product.unitQuantity) : 5) * perItem;
  const changeUnit = (unit: string | null) => {
    if (unit === f.unit) return;
    // Nom d'unité libre en cours de frappe (« sac », « sachet ») : les quantités saisies restent.
    const free = (u: string | null) => u !== null && !(UNITS as readonly string[]).includes(u);
    const same = sameMeasure(unit, f.unit) || (free(unit) && free(f.unit));
    setF((x) => ({ ...x, unit, initialStock: same ? x.initialStock : 0 }));
    if (same) return;
    // Retour à la mesure d'origine de la fiche : ses valeurs enregistrées ; sinon, nouvelles propositions.
    const original = !!product && sameMeasure(unit, product.unit);
    setContent(original && product.unit ? product.unitQuantity : undefined);
    setThreshold(original ? product.lowStockThreshold : undefined);
  };
  // Articles en stock : ceux saisis à la création, ceux du produit ensuite (un changement d'unité garde leur nombre).
  const items = !product ? (perItem ? Math.floor((f.initialStock ?? 0) / perItem) : 0)
    : sameMeasure(product.unit, f.unit) && perItem ? Math.floor(product.stock / perItem) : itemsIn(product);
  const [pricing, setPricing] = useState<Pricing>({ purchasePrice: product?.purchasePrice ?? null, purchaseDiscount: product?.purchaseDiscount ?? 0, price: product?.price ?? null });
  const [discountOk, setDiscountOk] = useState(true);
  const families = useMemo(() => familiesOf(s.products), [s.products]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [photo, setPhoto] = useState<PhotoChange>({ kind: 'keep' });
  const [photoBusy, setPhotoBusy] = useState(false);
  const onPhotoBusy = useCallback((b: boolean) => setPhotoBusy(b), []);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  // Code-barres : scannable directement dans le champ ; Entrée (suffixe du lecteur) n'enregistre pas la fiche.
  const barcodeRef = useRef<HTMLInputElement>(null);
  const [waitingScan, setWaitingScan] = useState(false);
  const [scanned, setScanned] = useState(false);
  const fixBarcode = () => {
    const { code, layoutFixed } = normalizeScan(f.barcode);
    if (code !== f.barcode) set('barcode', code);
    if (layoutFixed) toast('warning', 'Code corrigé (lecteur réglé sur un autre clavier). Voir le guide du lecteur.');
    return code;
  };
  const barcodeTaken = useMemo(() => {
    const code = normalizeScan(f.barcode).code;
    return code ? s.products.find((p) => p.barcode === code && p.id !== product?.id) ?? null : null;
  }, [f.barcode, s.products, product?.id]);
  const barcodeInvalid = /\s/.test(f.barcode.trim());

  const save = async () => {
    setError('');
    if (!f.name.trim() || !f.sku.trim()) return setError('Le nom et la référence sont obligatoires.');
    if (pricing.price == null) return setError('Prix de vente invalide (exemple : 12,500).');
    const priceProblem = pricingError(pricing, discountOk);
    if (priceProblem) return setError(priceProblem);
    if (f.unit === '') return setError('Écrivez le nom de l’unité (sachet, portion…).');
    if (!perItem) return setError(`Indiquez la quantité consommée par article vendu, en ${f.unit}.`);
    if (f.trackStock && (lowStock === null || f.initialStock === null)) return setError('Seuil ou stock initial invalide.');
    const links = f.categories.flatMap((l) => {
      const c = s.categories.find((x) => x.id === l.categoryId);
      return c ? [toLink(l, c, f.variant, f.name)] : [];
    });
    const unset = links.find((l) => l.quantity === null);
    if (unset) return setError(`Indiquez la quantité de « ${s.categories.find((c) => c.id === unset.categoryId)?.name} » consommée par article vendu (0 : rien).`);
    for (const l of links) {
      const c = s.categories.find((x) => x.id === l.categoryId)!;
      const effect = stockEffect(l, c, l.quantity, product, { items, draw: f.drawOnStock && f.trackStock });
      if (effect && effect.left < 0) {
        return setError(`Stock de « ${c.name} » insuffisant : il reste ${formatQty(effect.stock, c.unit ?? l.unit ?? null)}, il faut ${formatQty(effect.take, c.unit ?? l.unit ?? null)}. Diminuez la quantité en stock, réapprovisionnez la matière première ou choisissez « À chaque vente ».`);
      }
    }
    if (photoBusy) return setError('Patientez : la photo est en cours d’envoi.');
    const barcode = fixBarcode();
    if (barcodeInvalid) return setError('Le code-barres ne doit pas contenir d’espace.');
    if (barcodeTaken) return setError(`Code-barres ${barcode} déjà utilisé par « ${barcodeTaken.name}${barcodeTaken.variant ? ' ' + barcodeTaken.variant : ''} (${barcodeTaken.sku}) ».`);
    const used = (list: typeof links) => list.some((l) => {
      const effect = stockEffect(l, s.categories.find((x) => x.id === l.categoryId)!, l.quantity, product, { items, draw: f.drawOnStock && f.trackStock });
      return !!effect?.take;
    });
    setBusy(true);
    const body = {
      sku: f.sku.trim(), barcode: barcode || null, name: f.name.trim(), variant: f.variant.trim() || null,
      categories: links, price: pricing.price, family: cleanFamily(f.family),
      purchasePrice: pricing.purchasePrice, purchaseDiscount: pricing.purchasePrice === null ? 0 : pricing.purchaseDiscount, trackStock: f.trackStock, drawOnStock: f.drawOnStock,
      lowStockThreshold: lowStock ?? 0, unit: f.unit?.trim() || null, unitQuantity: perItem, active: f.active,
      ...(photo.kind === 'new' ? { photoUploadId: photo.uploadId } : photo.kind === 'remove' ? { removePhoto: true } : {}),
    };
    try {
      if (product) {
        const r = await call<{ product: Product }>('PUT', `/products/${product.id}`, body);
        s.patchProduct(r.product);
        if (links.some((l) => l.unit || l.stock !== undefined)) await s.reloadCatalog();
        toast('success', used(links) ? 'Produit mis à jour, stock des matières premières à jour.' : 'Produit mis à jour.');
      } else {
        await call('POST', '/products', { ...body, initialStock: f.initialStock ?? 0 });
        await s.reloadCatalog();
        toast('success', used(links) ? 'Produit créé, stock des matières premières à jour.' : 'Produit créé.');
      }
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={product ? 'Modifier le produit' : 'Nouveau produit'} onClose={onClose} wide
      footer={<>
        {product && <button className="btn btn-danger push-left" disabled={busy || photoBusy} onClick={onDelete}><Icon name="trash" size={18} />Supprimer</button>}
        <button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={busy || photoBusy} onClick={() => void save()}><Icon name="check" size={18} />{busy ? 'Enregistrement…' : photoBusy ? 'Envoi de la photo…' : 'Enregistrer'}</button>
      </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid-2">
          <label className="field"><span>Nom *</span><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} data-autofocus /></label>
          <label className="field"><span>Contenance / variante</span><input className="input" value={f.variant} onChange={(e) => set('variant', e.target.value)} placeholder="250 g, 500 ml…" /></label>
        </div>
        <div className="grid-3">
          <label className="field"><span>Référence *</span><input className="input" value={f.sku} onChange={(e) => set('sku', e.target.value)} spellCheck={false} /></label>
          <div className="field scan-field" data-waiting={waitingScan || undefined}>
            <label htmlFor="product-barcode">Code-barres</label>
            <div className="scan-input">
            <input id="product-barcode" ref={barcodeRef} className="input num" value={f.barcode} spellCheck={false} autoComplete="off"
              placeholder={waitingScan ? 'Scannez l’étiquette…' : 'Scanner ou saisir'}
              aria-invalid={!!barcodeTaken || barcodeInvalid || undefined}
              onChange={(e) => { set('barcode', e.target.value); setScanned(false); }}
              onBlur={() => { setWaitingScan(false); fixBarcode(); }}
              onKeyDown={(e) => {
                // Suffixe Entrée du lecteur : valide le code dans le champ, sans enregistrer la fiche.
                if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); fixBarcode(); setWaitingScan(false); setScanned(!!f.barcode.trim()); }
              }} />
            <button type="button" className="scan-btn" title="Scanner le code-barres" aria-label="Scanner le code-barres"
              onClick={() => { setWaitingScan(true); setScanned(false); barcodeRef.current?.focus(); barcodeRef.current?.select(); }}>
              <Icon name="scan" size={20} />
            </button>
            </div>
            {barcodeTaken
              ? <span className="field-error" role="alert">Déjà utilisé par {barcodeTaken.name}{barcodeTaken.variant ? ' ' + barcodeTaken.variant : ''} ({barcodeTaken.sku})</span>
              : barcodeInvalid ? <span className="field-error" role="alert">Pas d’espace dans un code-barres</span>
              : scanned ? <span className="field-ok"><Icon name="check" size={14} />Code lu</span>
              : waitingScan ? <span className="field-hint">En attente du lecteur…</span> : null}
          </div>
          <label className="field"><span>Famille</span>
            <input className="input" value={f.family} onChange={(e) => set('family', e.target.value)} list="product-families" maxLength={60} placeholder="Miel, Épices…" />
            <datalist id="product-families">{families.map((x) => <option key={x.name} value={x.name} />)}</datalist>
          </label>
        </div>
        <PricingFields value={pricing} onChange={setPricing} onDiscountValid={setDiscountOk} />
        {f.trackStock && <div className="grid-2">
          {!product && <label className="field"><span>Quantité en stock (articles)</span><QtyInput value={f.initialStock} unit={f.unit} onChange={(v) => set('initialStock', v)} aria-label="Stock initial" /></label>}
          <label className="field"><span>Alerte stock bas à partir de</span><QtyInput value={lowStock} unit={f.unit} onChange={setThreshold} aria-label="Seuil de stock bas" /></label>
        </div>}
        <CategoryPicker categories={s.categories} value={f.categories} onChange={(v) => set('categories', v)} variant={f.variant} name={f.name} trackStock={f.trackStock} canStock={s.can('stock.write')}
          product={product} items={items} draw={f.drawOnStock} onDraw={(v) => set('drawOnStock', v)} />
        {product?.unit && <div className="unit-box">
          <div className="grid-2">
            <div className="field"><span>Unité de stock</span><UnitSelect value={f.unit} onChange={changeUnit} /></div>
            {f.unit !== null && <label className="field"><span>Consommé par article vendu *</span><QtyInput value={perItem} unit={f.unit} onChange={setContent} aria-label="Quantité consommée par article vendu" /></label>}
          </div>
          <span className="field-hint" role="status">
            {f.unit === null ? 'Chaque vente retire 1 pièce du stock.'
              : !perItem ? `Indiquez combien de ${f.unit || 'cette unité'} part du stock à chaque article vendu.`
              : <>Chaque article vendu retire <b>{formatQty(perItem, f.unit)}</b>{f.unit === 'kg' ? ` (${formatQty(perItem, 'g')})` : f.unit === 'L' ? ` (${formatQty(perItem, 'ml')})` : ''} du stock.
                {!product && !!f.initialStock && ` Stock initial : ${itemsIn({ stock: f.initialStock, unitQuantity: perItem })} article(s).`}</>}
          </span>
          {product && perItem && product.stock > 0 && !sameMeasure(product.unit, f.unit) && (
            <div className="notice info"><Icon name="info" /><div>Le stock passera de <b>{formatQty(product.stock, product.unit)}</b>{product.unit ? '' : ' pièce(s)'} à <b>{formatQty(itemsIn(product) * perItem, f.unit)}</b>{f.unit ? '' : ' pièce(s)'} : toujours {itemsIn(product)} article(s).</div></div>
          )}
        </div>}
        <PhotoField current={product?.imageUrl ?? null} onChange={setPhoto} onBusy={onPhotoBusy} />
        <div className="row" style={{ gap: 24 }}>
          <label className="check"><input type="checkbox" checked={f.trackStock} onChange={(e) => set('trackStock', e.target.checked)} />Suivre le stock du produit</label>
          <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />Proposé à la vente</label>
        </div>
        {!f.trackStock && <span className="field-hint">Préparé à la demande : seul le stock des matières premières limite la vente.</span>}
        {product && <span className="field-hint">Le stock se modifie depuis l’écran Stocks (réapprovisionnement, ajustement, inventaire) afin d’être tracé.</span>}
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button hidden />
      </form>
    </Modal>
  );
}
