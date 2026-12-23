import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  categoryUse, computeTotals, formatAmount, formatDT, formatQty, formatTND, itemsFromCategory, itemsIn, itemsPossible, pointsBlocks, pointsOf, smallUnit,
  type ClubLookup, type Discount, type InsufficientStockDetail, type Product, type Sale, type ShopSettings,
} from '@jarmonie/shared';
import { MAX_PARKED, useSession, type CartLine, type ParkedSale } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { Photo, Thumb } from '../components/Photo';
import { categoryStock, StockBadge } from '../components/StockBadge';
import { Modal } from '../components/Modal';
import { normalizeScan, useScanner } from '../lib/useScanner';
import { ApiFailure, call, errorMessage } from '../lib/api';
import { Pager } from '../components/Pager';
import { QtyInput } from '../components/QtyInput';
import { MoneyInput } from '../components/MoneyInput';
import { normalize } from '../lib/text';
import { pending, type PendingCheckout } from '../lib/pending';
import { CheckoutModal } from './Checkout';
import { ReceiptModal } from './Receipt';
import { DiscountModal } from './DiscountModal';
import { CustomerDialog, rewardText } from '../components/CustomerDialog';
import { familiesOf } from '../components/Families';

/** « Café 36 g · Lait 300 ml » : quantités retirées des catégories. */
const uses = (p: Product, qty: number) => p.categories.filter((c) => c.quantity > 0).map((c) => `${c.name} ${formatQty(c.quantity * qty, smallUnit(c.unit))}`).join(' · ');

export function PosScreen() {
  const s = useSession();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [family, setFamily] = useState<string | null>(null);
  // Le panier appartient à la session : il reste intact quand on change d'écran.
  const { cart, setCart, setDiscount, customer } = s;
  const [flashId, setFlashId] = useState<number | null>(null);
  const [warnings, setWarnings] = useState<Record<number, string>>({});
  const [modal, setModal] = useState<
    | { kind: 'none' }
    | { kind: 'discount' }
    | { kind: 'clear' }
    | { kind: 'checkout'; resume?: PendingCheckout }
    | { kind: 'receipt'; sale: Sale; recovered?: boolean }
    | { kind: 'quick'; product: Product; addAfter: boolean }
    | { kind: 'manual' }
    | { kind: 'customer' }
  >({ kind: 'none' });
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(8);
  const gridRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const cartEndRef = useRef<HTMLDivElement>(null);

  const byId = useMemo(() => new Map(s.products.map((p) => [p.id, p])), [s.products]);
  const sellable = useMemo(() => s.products.filter((p) => p.active), [s.products]);

  // Reprise d'un encaissement non confirmé (coupure réseau, fermeture de l'application…).
  useEffect(() => {
    const p = pending.load();
    if (p) setModal({ kind: 'checkout', resume: p });
  }, []);

  const filtered = useMemo(() => {
    const q = normalize(query.trim());
    return sellable.filter((p) => {
      if (family && p.family !== family) return false;
      if (!q) return true;
      // La famille compte dans la recherche : « miel » trouve tous les produits de la famille Miel.
      return normalize(`${p.name} ${p.variant ?? ''} ${p.family ?? ''} ${p.sku}`).includes(q) || p.barcode === query.trim();
    });
  }, [sellable, query, family]);
  const families = useMemo(() => familiesOf(sellable), [sellable]);
  useEffect(() => { if (family && !families.some((f) => f.name === family)) setFamily(null); }, [families, family]);

  // Pagination : 4 produits par ligne, autant de lignes que la hauteur de l'écran le permet (--card-h : hauteur minimale).
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const cardH = parseFloat(cs.getPropertyValue('--card-h')) || 200;
      const gap = parseFloat(cs.rowGap) || 12;
      const inner = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const rows = Math.max(1, Math.floor((inner + gap) / (cardH + gap)));
      setPerPage(4 * rows);
      // Les lignes se partagent toute la hauteur disponible : les photos en profitent.
      el.style.setProperty('--row-h', `${Math.max(cardH, Math.floor((inner + gap) / rows - gap))}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pages = Math.max(1, Math.ceil(filtered.length / perPage));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * perPage, current * perPage);
  useEffect(() => { setPage(1); }, [query, family]);

  const qtyInCart = (id: number) => cart.find((l) => l.productId === id)?.qty ?? 0;

  const lines = cart.map((l) => ({ ...l, product: byId.get(l.productId) })).filter((l): l is CartLine & { product: Product } => !!l.product);
  const catStock = useMemo(() => categoryStock(s.categories), [s.categories]);
  /** Articles possibles d'un produit, une fois servies les autres lignes du panier qui consomment les mêmes catégories. */
  const limitOf = (p: Product) => {
    const taken = categoryUse(cart.flatMap((l) => {
      const product = l.productId === p.id ? undefined : byId.get(l.productId);
      return product ? [{ product, qty: l.qty }] : [];
    }));
    const max = itemsPossible(p, catStock, taken);
    const own = p.trackStock && itemsIn(p) <= max;
    const category = own ? undefined : p.categories.find((c) => itemsFromCategory(catStock.get(c.categoryId), c.quantity, taken.get(c.categoryId)) === max);
    return { max, category };
  };
  const shortage = (p: Product, { max, category }: ReturnType<typeof limitOf>) => (category
    ? `Stock de « ${category.name} » insuffisant pour ${p.name}${max > 0 ? ` : ${max} possible${max > 1 ? 's' : ''}` : ''}.`
    : max <= 0 ? `Stock insuffisant : ${p.name} est en rupture.` : `Stock insuffisant : ${max} ${p.name} disponible${max > 1 ? 's' : ''}.`);
  const subtotal = lines.reduce((n, l) => n + l.product.price * l.qty, 0);
  // Remise réellement applicable : taux du ticket de réduction, solde de points et récompense suivent toujours leur dernier état.
  const discount = useMemo<Discount>(() => {
    const d = s.discount;
    if (d.type === 'coupon') return { type: 'coupon', value: s.settings.couponPercent };
    if (d.type === 'points') {
      const value = customer ? Math.min(d.value, pointsBlocks(customer.customer.balance, customer.settings, subtotal) * customer.settings.pointsValue) : 0;
      return value > 0 ? { type: 'points', value } : { type: 'none' };
    }
    if (d.type === 'reward') {
      const r = customer?.rewards.find((x) => x.id === d.rewardId && (x.status === 'validee' || x.status === 'proposee'));
      return r && r.kind !== 'cadeau' ? { type: 'reward', rewardId: r.id, mode: r.kind!, value: r.value! } : { type: 'none' };
    }
    return d;
  }, [s.discount, s.settings.couponPercent, customer, subtotal]);
  const totals = useMemo(() => {
    try {
      return computeTotals(lines.map((l) => ({ unitPrice: l.product.price, quantity: l.qty })), discount);
    } catch {
      return computeTotals([], { type: 'none' });
    }
  }, [lines, discount]);
  const itemCount = lines.reduce((n, l) => n + l.qty, 0);

  const addProduct = useCallback((p: Product, qty = 1) => {
    if (!p.active) return toast('warning', `${p.name} n’est plus proposé à la vente.`);
    const current = cart.find((l) => l.productId === p.id)?.qty ?? 0;
    const limit = limitOf(p);
    const short = p.trackStock && current + qty > itemsIn(p); // stock du produit lui-même
    // Selon les autorisations : un produit sans prix ou en rupture ouvre la saisie rapide (prix, réapprovisionnement).
    if ((p.price > 0 || s.can('catalog.write')) && (!short || s.can('stock.write')) && (p.price <= 0 || short)) {
      return setModal({ kind: 'quick', product: p, addAfter: true });
    }
    if (p.price <= 0) return toast('warning', `${p.name}${p.variant ? ' ' + p.variant : ''} : prix à définir par un administrateur.`);
    if (current + qty > limit.max) return toast('error', shortage(p, limit));
    setCart((c) => (c.some((l) => l.productId === p.id)
      ? c.map((l) => (l.productId === p.id ? { ...l, qty: l.qty + qty } : l))
      : [...c, { productId: p.id, qty }]));
    setFlashId(p.id);
    setTimeout(() => cartEndRef.current?.scrollIntoView({ block: 'nearest' }), 0);
  }, [cart, toast, s, byId, catStock]);

  const setQty = (id: number, qty: number) => {
    const p = byId.get(id);
    if (!p) return;
    if (qty <= 0) return setCart((c) => c.filter((l) => l.productId !== id));
    const limit = limitOf(p);
    if (qty > limit.max) {
      toast('error', shortage(p, limit));
      if (limit.max <= 0) return;
      qty = limit.max;
    }
    setCart((c) => c.map((l) => (l.productId === id ? { ...l, qty } : l)));
    setWarnings((w) => { const { [id]: _, ...rest } = w; return rest; });
  };

  const layoutWarned = useRef(false);
  /**
   * Traite un code-barres (scan ou saisie manuelle) : correspondance exacte sur le code-barres du produit
   * (chaque contenance a le sien), puis mêmes règles que le clic (prix, stock, disponibilité).
   * Renvoie un message d'erreur, ou null si le produit a été ajouté / la saisie rapide ouverte. Panier intact en cas d'erreur.
   */
  const handleCode = useCallback(async (raw: string, opts: { quiet?: boolean } = {}): Promise<string | null> => {
    const { code, layoutFixed } = normalizeScan(raw);
    setQuery('');
    if (!code) return 'Code-barres vide.';
    if (layoutFixed && !layoutWarned.current) {
      layoutWarned.current = true;
      toast('warning', 'Lecteur réglé sur un autre clavier : code corrigé automatiquement. Réglez le lecteur en AZERTY (voir le guide).');
    }
    let p = s.products.find((x) => x.barcode === code);
    if (!p) {
      // Produit créé sur un autre poste depuis le chargement du catalogue : vérification auprès du serveur.
      try {
        const r = await call<{ product: Product }>('GET', `/products/by-barcode/${encodeURIComponent(code)}`);
        p = r.product;
        void s.reloadCatalog();
      } catch (e) {
        const msg = e instanceof ApiFailure && e.code === 'NOT_FOUND'
          ? `Code-barres inconnu : ${code}`
          : `Code-barres inconnu dans le catalogue chargé : ${code} (serveur injoignable).`;
        if (!opts.quiet) toast('error', msg);
        return msg;
      }
    }
    addProduct(p);
    return null;
  }, [s, addProduct, toast]);

  const onScan = useCallback((code: string) => { void handleCode(code); }, [handleCode]);
  useScanner(onScan, modal.kind === 'none');

  // Le champ de scan reste prêt : focus rendu après chaque fenêtre, et indicateur quand un autre champ l'a pris.
  const [scanReady, setScanReady] = useState(true);
  useEffect(() => {
    const update = () => {
      const a = document.activeElement as HTMLElement | null;
      const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && !a.hasAttribute('data-scan-target');
      setScanReady(!typing);
    };
    const later = () => setTimeout(update, 0);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', later);
    return () => { document.removeEventListener('focusin', update); document.removeEventListener('focusout', later); };
  }, []);
  // Une fenêtre ouverte entre-temps (F6…) garde le curseur.
  const focusScan = () => { if (!document.querySelector('.modal')) searchRef.current?.focus(); };
  useEffect(() => {
    if (modal.kind !== 'none') return;
    const t = setTimeout(focusScan, 0);
    return () => clearTimeout(t);
  }, [modal.kind]);

  const clearSale = () => {
    setCart([]);
    setDiscount({ type: 'none' });
    s.setCustomer(null);
    setWarnings({});
    setQuery('');
    setModal({ kind: 'none' });
    setTimeout(focusScan, 0);
  };

  const openCheckout = useCallback(() => {
    const p = pending.load();
    if (p) return setModal({ kind: 'checkout', resume: p });
    if (!lines.length) return toast('info', 'Le panier est vide.');
    if (!s.online) return toast('error', 'Connexion au serveur indisponible : encaissement impossible pour le moment.');
    if (s.cash === null) return toast('warning', 'La caisse est fermée : ouvrez-la depuis l’écran « Caisse ».');
    setModal({ kind: 'checkout' });
  }, [lines.length, s.online, s.cash, toast]);

  // ---------- Ventes en attente ----------
  // Le client est parti chercher un article : on met sa vente de côté, on sert le suivant, puis on la reprend.
  const { parked, setParked } = s;
  const parkedTotal = (p: ParkedSale) => p.lines.reduce((t, l) => t + (byId.get(l.productId)?.price ?? 0) * l.qty, 0);
  const parkedCount = (p: ParkedSale) => p.lines.reduce((n, l) => n + l.qty, 0);
  const snapshot = (): ParkedSale => ({ id: Date.now(), lines: cart, discount: s.discount, customer, parkedAt: new Date().toISOString() });
  const park = () => {
    if (!cart.length) return toast('info', 'Le panier est vide : rien à mettre en attente.');
    if (parked.length >= MAX_PARKED) return toast('warning', `Déjà ${MAX_PARKED} ventes en attente : reprenez-en une d’abord.`);
    setParked((p) => [...p, snapshot()]);
    clearSale();
    toast('success', 'Vente mise en attente. Vous pouvez servir le client suivant.');
  };
  const resume = (id: number) => {
    const p = parked.find((x) => x.id === id);
    if (!p) return;
    // Panier en cours non vide : il prend la place de la vente reprise (échange), rien n'est perdu.
    setParked((list) => (cart.length ? list.map((x) => (x.id === id ? snapshot() : x)) : list.filter((x) => x.id !== id)));
    setCart(p.lines);
    setDiscount(p.discount);
    s.setCustomer(p.customer);
    setWarnings({});
    toast('success', cart.length ? 'Vente reprise. La vente qui était en cours est mise en attente à sa place.' : 'Vente reprise.');
    setTimeout(focusScan, 0);
  };
  const parkRef = useRef(park);
  parkRef.current = park;

  // Raccourcis clavier de l'écran de vente.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modal.kind !== 'none') return;
      if (e.key === 'F3' || (e.ctrlKey && e.key.toLowerCase() === 'f')) { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
      else if (e.key === 'F4') { e.preventDefault(); setModal({ kind: 'manual' }); }
      else if (e.key === 'F6') { e.preventDefault(); setModal({ kind: 'customer' }); }
      else if (e.key === 'F8') { e.preventDefault(); parkRef.current(); }
      else if (e.key === 'F9') { e.preventDefault(); if (lines.length) setModal({ kind: 'discount' }); }
      else if (e.key === 'F12' || (e.ctrlKey && e.key === 'Enter')) { e.preventDefault(); openCheckout(); }
      else if (e.ctrlKey && e.key === 'Delete') { e.preventDefault(); if (lines.length) setModal({ kind: 'clear' }); }
      else if (e.key === 'PageDown') { e.preventDefault(); setPage((p) => Math.min(pages, Math.min(p, pages) + 1)); }
      else if (e.key === 'PageUp') { e.preventDefault(); setPage((p) => Math.max(1, Math.min(p, pages) - 1)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal.kind, lines.length, openCheckout, pages]);

  const onSearchEnter = () => {
    const q = query.trim();
    if (!q) return;
    // Saisie manuelle : code-barres exact, puis référence exacte, puis résultat unique de la recherche.
    const { code } = normalizeScan(q);
    if (s.products.some((p) => p.barcode === code)) { void handleCode(q); return; }
    const exact = s.products.find((p) => p.sku.toLowerCase() === q.toLowerCase());
    if (exact) { addProduct(exact); setQuery(''); return; }
    if (filtered.length === 1) { addProduct(filtered[0]!); setQuery(''); return; }
    if (!filtered.length) {
      if (/^\d{6,}$/.test(code)) { void handleCode(q); return; }
      toast('warning', `Aucun produit pour « ${q} ».`);
    }
  };

  const onRejected = (e: ApiFailure) => {
    setModal({ kind: 'none' });
    if (e.code === 'INSUFFICIENT_STOCK' && Array.isArray(e.details)) {
      const w: Record<number, string> = {};
      for (const d of e.details as InsufficientStockDetail[]) w[d.productId] = `Stock${d.category ? ` de « ${d.category} »` : ''} insuffisant : ${d.available} disponible${d.available > 1 ? 's' : ''} (demandé : ${d.requested}).`;
      setWarnings(w);
    }
    toast('error', e.message);
    // Taux du ticket de réduction modifié sur un autre poste.
    if (e.code === 'DISCOUNT_NOT_ALLOWED') void call<{ settings: ShopSettings }>('GET', '/settings').then((r) => s.setSettings(r.settings)).catch(() => undefined);
    if (e.code === 'DISCOUNT_NOT_ALLOWED' || e.code === 'NOT_FOUND') void s.refreshCustomer();
    if (e.code === 'CASH_CLOSED') void s.reloadCash();
    if (['INSUFFICIENT_STOCK', 'TOTAL_MISMATCH', 'PRODUCT_UNAVAILABLE'].includes(e.code)) void s.reloadCatalog();
  };

  const restoreFromPending = (p: PendingCheckout) => {
    setCart(p.request.lines.map((l) => ({ productId: l.productId, qty: l.quantity })));
    setDiscount(p.request.discount);
    if (p.customerPhone) void call<{ found: ClubLookup | null }>('POST', '/club/lookup', { phone: p.customerPhone }).then((r) => s.setCustomer(r.found)).catch(() => undefined);
    setModal({ kind: 'none' });
  };

  return (
    <div className="pos">
      <section className="catalog" aria-label="Catalogue">
        <div className="catalog-head">
          <div className="search">
            <Icon name="search" className="lead" />
            <input
              ref={searchRef}
              data-scan-target
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); onSearchEnter(); }
                if (e.key === 'Escape') { setQuery(''); }
              }}
              placeholder="Rechercher un produit, une famille, une référence ou scanner un code-barres"
              aria-label="Rechercher ou scanner"
              autoFocus
              spellCheck={false}
            />
            <div className="search-tools">
            <button type="button" className="scan-state" data-ready={scanReady || undefined} onClick={focusScan}
              title={scanReady ? 'Le lecteur peut scanner à tout moment' : 'Un autre champ est actif : cliquez pour reprendre le scan'}>
              <Icon name="barcode" size={16} />{scanReady ? 'Scan prêt' : 'Scan en pause'}
            </button>
            <button type="button" className="btn btn-sm btn-ghost manual-code" onClick={() => setModal({ kind: 'manual' })} title="Saisir le code-barres au clavier">
              <Icon name="keyboard" size={16} />Saisir un code
            </button>
            </div>
          </div>
          {/* Familles seulement : un clic affiche les produits de la famille. */}
          <div className="chips" role="group" aria-label="Filtrer par famille">
            <button className="chip" aria-pressed={family === null} onClick={() => setFamily(null)}>
              Tous<span className="count">{sellable.length}</span>
            </button>
            {families.map((f) => (
              <button key={f.name} className="chip family-chip" aria-pressed={family === f.name} title={`Famille ${f.name}`}
                onClick={() => setFamily(family === f.name ? null : f.name)}>
                <Icon name="tag" size={14} />{f.name}<span className="count">{f.count}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="product-grid" ref={gridRef}>
          {s.productsLoading && !s.products.length && <div className="empty"><div className="spinner" />Chargement du catalogue…</div>}
          {!s.productsLoading && !filtered.length && (
            <div className="empty">
              <Icon name="search" size={36} />
              <strong>Aucun produit trouvé</strong>
              <span>Essayez un autre mot, une référence (JM-021) ou scannez l’étiquette.</span>
            </div>
          )}
          {visible.map((p) => {
            const inCart = qtyInCart(p.id);
            const out = p.trackStock && itemsIn(p) <= 0;
            const { max } = limitOf(p);
            const unavailable = p.price <= 0 || max <= 0;
            const fixable = (p.price <= 0 || out) && (p.price > 0 || s.can('catalog.write')) && (!out || s.can('stock.write'));
            return (
              <button key={p.id} className="product" data-cat={p.categoryColor ?? undefined} aria-disabled={unavailable && !fixable} data-fix={fixable || undefined} onClick={() => addProduct(p)}
                aria-label={`${p.name} ${p.variant ?? ''}, ${p.price > 0 ? formatTND(p.price) : 'prix à définir'}`}>
                <div className="product-media">
                  <Photo src={p.imageUrl} />
                  {inCart > 0 && <span className="product-qty-badge num" aria-label={`${inCart} dans le panier`}>{inCart}</span>}
                </div>
                <div className="product-body">
                  <span className="product-name">{p.name}</span>
                  {p.variant && <span className="product-variant">{p.variant}</span>}
                  <div className="product-foot">
                    {p.price > 0
                      ? <span className="product-price money">{formatAmount(p.price)}</span>
                      : <span className="product-price tbd">{s.can('catalog.write') ? 'Définir le prix' : 'Prix à définir'}</span>}
                    <StockBadge p={p} remaining={p.stock - inCart * p.unitQuantity} possible={max - inCart} />
                  </div>
                </div>
              </button>
            );
          })}
        </div>
        {filtered.length > 0 && <Pager page={current} pages={pages} total={filtered.length} pageSize={perPage} onChange={setPage} />}
      </section>

      <aside className="cart" aria-label="Panier">
        <div className="cart-head">
          <h2>Vente en cours</h2>
          <span className="count num">{itemCount} article{itemCount > 1 ? 's' : ''}</span>
          {s.cash && <span className="till-pill" title={`Caisse ouverte par ${s.cash.openedBy}`} aria-label="Caisse ouverte"><span className="dot" />Ouverte</span>}
          <button className="btn btn-sm park-btn" disabled={!lines.length || parked.length >= MAX_PARKED} onClick={park}
            title={parked.length >= MAX_PARKED ? `Déjà ${MAX_PARKED} ventes en attente` : 'Mettre la vente de côté pour servir le client suivant (F8)'}>
            <Icon name="clock" size={16} />Mettre en attente
          </button>
          <button className="btn btn-ghost btn-sm btn-icon" disabled={!lines.length} onClick={() => setModal({ kind: 'clear' })} title="Vider le panier (Ctrl+Suppr)" aria-label="Vider le panier">
            <Icon name="trash" size={18} />
          </button>
        </div>
        {s.cash === null && s.can('cash.operate') && (
          <div className="till-closed" role="status">
            <div><strong>La caisse est fermée</strong><br />Ouvrez une session avec le fond de caisse pour pouvoir encaisser.</div>
            <button className="btn btn-primary" onClick={() => s.go('caisse')}><Icon name="unlock" size={18} />Ouvrir la caisse</button>
          </div>
        )}
        {parked.length > 0 && (
          <div className="parked-bar" role="group" aria-label="Ventes en attente">
            <span className="parked-title">En attente ({parked.length}/{MAX_PARKED}) — touchez pour reprendre</span>
            <div className="parked-list">
              {parked.map((p, i) => (
                <button key={p.id} className="parked-sale" onClick={() => resume(p.id)} aria-label={`Reprendre la vente en attente ${i + 1}`}>
                  <strong>{p.customer ? p.customer.customer.firstName : `Client ${i + 1}`}</strong>
                  <span className="num">{parkedCount(p)} art. · {formatAmount(parkedTotal(p))}</span>
                  <small className="num">{new Date(p.parkedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Tunis' })}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        <ClubBar customer={customer} onOpen={() => setModal({ kind: 'customer' })} onClear={() => s.setCustomer(null)} />
        <div className="cart-lines">
          {!lines.length && (
            <div className="empty">
              <Icon name="barcode" size={40} />
              <strong>Panier vide</strong>
              <span>Scannez un article ou touchez un produit pour l’ajouter.</span>
            </div>
          )}
          {lines.map((l) => (
            <div key={l.productId} className={`cart-line${flashId === l.productId ? ' flash' : ''}`} onAnimationEnd={() => setFlashId(null)}>
              <div className="name"><Thumb src={l.product.imageUrl} /><div>{l.product.name}<small>{[l.product.variant, l.product.sku].filter(Boolean).join(' · ')}</small></div></div>
              <div className="line-total money">{formatAmount(l.product.price * l.qty)}</div>
              <div className="row2">
                <div className="qty">
                  <button onClick={() => setQty(l.productId, l.qty - 1)} aria-label={`Retirer un ${l.product.name}`}><Icon name={l.qty === 1 ? 'trash' : 'minus'} size={16} /></button>
                  <input className="num" inputMode="numeric" value={l.qty} aria-label={`Quantité ${l.product.name}`}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); focusScan(); } }}
                    onChange={(e) => { const n = parseInt(e.target.value.replace(/\D/g, ''), 10); if (!Number.isNaN(n)) setQty(l.productId, n); }} />
                  <button onClick={() => setQty(l.productId, l.qty + 1)} aria-label={`Ajouter un ${l.product.name}`}><Icon name="plus" size={16} /></button>
                </div>
                <span className="unit money">{formatAmount(l.product.price)} / u{l.product.unit && l.product.trackStock && <small className="uses">{formatQty(l.qty * l.product.unitQuantity, l.product.unit)} du stock</small>}{uses(l.product, l.qty) && <small className="uses">{uses(l.product, l.qty)}</small>}</span>
              </div>
              {warnings[l.productId] && <div className="warn field-error"><Icon name="alert" size={16} />{warnings[l.productId]}</div>}
            </div>
          ))}
          <div ref={cartEndRef} />
        </div>
        <div className="cart-foot">
          <div className="sum-row"><span>Sous-total</span><span className="money">{formatAmount(totals.subtotal)}</span></div>
          {totals.discount > 0 && (
            <div className="sum-row discount">
              <span>{discount.type === 'percent' ? `Remise ${discount.value} %` : discount.type === 'coupon' ? `Ticket de réduction ${discount.value} %` : discount.type === 'points' ? 'Points du Club' : discount.type === 'reward' ? 'Cadeau du Club' : 'Remise'}</span>
              <span className="money">−{formatAmount(totals.discount)}</span>
            </div>
          )}
          <div className="total-row" aria-live="polite">
            <span className="label">Total</span>
            <span className="value money">{formatAmount(totals.total)}<small>TND</small></span>
          </div>
          <div className="cart-actions">
            <button className="btn btn-lg" disabled={!lines.length || !s.can('sale.discount')} onClick={() => setModal({ kind: 'discount' })} title="Remise">
              <Icon name="percent" />Remise
            </button>
            <button className="btn btn-primary btn-checkout" disabled={!lines.length || !s.online || s.cash === null} onClick={openCheckout}>
              {!s.online ? <><Icon name="wifiOff" />Hors ligne</> : s.cash === null ? <><Icon name="lock" />Caisse fermée</> : 'Encaisser'}
            </button>
          </div>
        </div>
      </aside>

      {modal.kind === 'discount' && (
        <DiscountModal subtotal={totals.subtotal} current={discount} onClose={() => setModal({ kind: 'none' })}
          onApply={(d) => { setDiscount(d); setModal({ kind: 'none' }); }} />
      )}
      {modal.kind === 'clear' && (
        <Modal title="Vider le panier ?" onClose={() => setModal({ kind: 'none' })}
          footer={<>
            <button className="btn" onClick={() => setModal({ kind: 'none' })}>Annuler</button>
            <button className="btn btn-danger" data-autofocus onClick={clearSale}><Icon name="trash" size={18} />Vider le panier</button>
          </>}>
          <p style={{ margin: 0 }}>Les {itemCount} article{itemCount > 1 ? 's' : ''} de la vente en cours seront retirés.</p>
        </Modal>
      )}
      {modal.kind === 'checkout' && (
        <CheckoutModal
          resume={modal.resume}
          lines={lines.map((l) => ({ productId: l.productId, quantity: l.qty }))}
          discount={discount}
          onDiscount={setDiscount}
          totals={totals}
          itemCount={itemCount}
          onCancel={() => setModal({ kind: 'none' })}
          onAbandonResume={(p) => restoreFromPending(p)}
          onRejected={onRejected}
          onDone={(sale, recovered) => {
            setModal({ kind: 'receipt', sale, recovered });
            void s.reloadCatalog();
            void s.reloadCash();
          }}
        />
      )}
      {modal.kind === 'quick' && (
        <QuickSetup product={modal.product} onClose={() => setModal({ kind: 'none' })}
          onSaved={(p) => {
            s.patchProduct(p);
            setModal({ kind: 'none' });
            if (modal.addAfter && p.price > 0 && limitOf(p).max > qtyInCart(p.id)) {
              setCart((c) => (c.some((l) => l.productId === p.id)
                ? c.map((l) => (l.productId === p.id ? { ...l, qty: l.qty + 1 } : l))
                : [...c, { productId: p.id, qty: 1 }]));
              setFlashId(p.id);
            }
          }} />
      )}
      {modal.kind === 'customer' && <CustomerDialog onClose={() => setModal({ kind: 'none' })} />}
      {modal.kind === 'manual' && <ManualCode onClose={() => setModal({ kind: 'none' })} onSubmit={(code) => handleCode(code, { quiet: true })} />}
      {modal.kind === 'receipt' && <ReceiptModal sale={modal.sale} recovered={modal.recovered} onNewSale={clearSale} />}
    </div>
  );
}

/** Client du Club dans la vente en cours. Facultatif : on peut toujours vendre sans fiche. */
function ClubBar({ customer, onOpen, onClear }: { customer: ClubLookup | null; onOpen: () => void; onClear: () => void }) {
  if (!customer) {
    return <button className="club-bar" onClick={onOpen} title="Client du Club (F6)"><Icon name="heart" size={20} /><span><strong>Client du Club</strong><small>Demandez son numéro de téléphone</small></span><Icon name="search" size={18} /></button>;
  }
  const { customer: c, settings, rewards } = customer;
  const blocks = pointsBlocks(c.balance, settings);
  const ready = rewards.find((r) => r.status === 'validee' || r.status === 'proposee');
  return (
    <div className="club-bar on" data-reward={!!ready || undefined}>
      <button onClick={onOpen} title="Voir la fiche (F6)" aria-label={`Fiche de ${c.firstName}`}>
        <Icon name={ready ? 'gift' : 'heart'} size={20} />
        <span><strong>{c.firstName} · {Math.max(0, pointsOf(c.balance))} points</strong>
          <small>{ready ? `${ready.kind === 'cadeau' ? 'Cadeau : ' : ''}${rewardText(ready)}` : blocks > 0 ? `${formatDT(blocks * settings.pointsValue)} de remise possible` : c.visits ? `${c.visits} visite${c.visits > 1 ? 's' : ''} · ${formatDT(c.net)} d’achats` : 'Première visite'}</small></span>
      </button>
      <button className="club-clear" onClick={onClear} aria-label="Retirer le client de la vente" title="Retirer le client"><Icon name="x" size={18} /></button>
    </div>
  );
}

/** Saisie manuelle d'un code-barres illisible ou d'un lecteur indisponible. */
function ManualCode({ onClose, onSubmit }: { onClose: () => void; onSubmit: (code: string) => Promise<string | null> }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    const err = await onSubmit(code);
    setBusy(false);
    if (err) { setError(err); return; }
    onClose();
  };
  return (
    <Modal title="Saisir un code-barres" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={!code.trim() || busy} onClick={() => void submit()}><Icon name="plus" size={18} />Ajouter au panier</button></>}>
      <label className="field">
        <span>Code-barres (chiffres sous les barres)</span>
        <input className="input num input-lg" value={code} data-autofocus inputMode="numeric" spellCheck={false} autoComplete="off" aria-label="Code-barres"
          onChange={(e) => { setCode(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } }} />
      </label>
      <p className="field-hint" style={{ margin: '8px 0 0' }}>Saisissez tous les chiffres, zéros initiaux compris. Le lecteur peut aussi scanner directement dans ce champ.</p>
      {error && <div className="notice danger" role="alert" style={{ marginTop: 12 }}><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

/** Saisie rapide administrateur depuis la caisse : prix de vente et réapprovisionnement tracé. */
function QuickSetup({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (p: Product) => void }) {
  const toast = useToast();
  const s = useSession();
  const canStock = product.trackStock && s.can('stock.write');
  const [price, setPrice] = useState<number | null>(product.price > 0 ? product.price : null);
  const [qty, setQty] = useState<number | null>(itemsIn(product) <= 0 ? null : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (price === null || price <= 0) return setError('Saisissez un prix de vente supérieur à 0 (exemple : 12,500).');
    const add = qty ?? 0;
    setBusy(true);
    setError('');
    try {
      let p = product;
      if (price !== product.price) {
        p = (await call<{ product: Product }>('PUT', `/products/${product.id}`, {
          sku: p.sku, barcode: p.barcode, name: p.name, variant: p.variant, categoryId: p.categoryId, price,
          trackStock: p.trackStock, lowStockThreshold: p.lowStockThreshold, active: p.active,
        })).product;
      }
      if (add > 0 && canStock) {
        p = (await call<{ product: Product }>('POST', '/stock/adjustments', {
          productId: p.id, mode: 'delta', value: add, reason: 'reapprovisionnement', note: 'Saisie rapide depuis la caisse',
        })).product;
      }
      toast('success', `${p.name}${p.variant ? ' ' + p.variant : ''} : ${formatAmount(p.price)} TND${p.trackStock ? ` · ${formatQty(p.stock, p.unit)} en stock` : ''}.`);
      onSaved(p);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`${product.name}${product.variant ? ' — ' + product.variant : ''}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose} disabled={busy}>Annuler</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />{busy ? 'Enregistrement…' : 'Enregistrer et ajouter'}</button></>}>
      <div className="notice info"><Icon name="info" />
        <div><strong>{product.price <= 0 ? 'Prix non défini' : 'Stock insuffisant'}</strong>
          Ce produit vient du catalogue importé (code-barres {product.barcode ?? product.sku}). Complétez-le ici : il sera aussitôt vendable.</div>
      </div>
      <div className="grid-2">
        <label className="field"><span>Prix de vente (TND)</span>
          <MoneyInput value={price} onChange={setPrice} disabled={!s.can('catalog.write')} aria-label="Prix de vente" data-autofocus onEnter={() => void save()} />
        </label>
        {canStock && (
          <label className="field"><span>Quantité reçue (stock actuel : {formatQty(product.stock, product.unit)})</span>
            <QtyInput value={qty} unit={product.unit} onChange={setQty} aria-label="Quantité à ajouter au stock" onEnter={() => void save()} />
          </label>
        )}
      </div>
      <span className="field-hint">L’ajout de stock est tracé comme un réapprovisionnement dans l’écran Stocks.</span>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
