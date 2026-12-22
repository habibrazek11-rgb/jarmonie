import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { can as canDo, ROLE_LABELS, type CashSession, type Category, type ClubLookup, type ClubSummary, type Discount, type LoginStart, type Permission, type Product, type ShopSettings, type User } from '@jarmonie/shared';
import type { LocalConfig, SessionInfo } from './env';
import { call, setUnauthenticatedHandler } from './lib/api';
import { SessionCtx, type CartLine, type ParkedSale, type Route, type Session } from './session';
import { Icon, type IconName } from './components/Icon';
import { JarMark } from './components/Brand';
import { useToast } from './components/Toasts';
import { LoginScreen } from './screens/Login';
import { ServerSetup } from './screens/ServerSetup';
import { FirstStart } from './screens/FirstStart';
import { StockAlertsPanel, useClubAlerts, useStockAlerts, type StockFocus } from './components/StockAlerts';
import { BackupDialog } from './components/BackupDialog';
import { PosScreen } from './screens/Pos';
import { ProductsScreen } from './screens/Products';
import { StockScreen } from './screens/Stock';
import { HistoryScreen } from './screens/History';
import { UsersScreen } from './screens/Users';
import { PersonnelScreen } from './screens/Personnel';
import { AccountDialog } from './components/AccountDialog';
import { MySalaryDialog } from './screens/Payroll';
import { ShopDialog } from './components/SettingsDialogs';
import { CashScreen } from './screens/Cash';
import { CategoriesScreen } from './screens/Categories';
import { RevenueScreen } from './screens/Revenue';
import { ClubScreen } from './screens/Club';

/** Navigation groupée : ventes · pilotage · catalogue · réglages. */
const NAV: { id: Route; label: string; icon: IconName; perm: Permission; group: number }[] = [
  { id: 'vente', label: 'Vente', icon: 'caisse', perm: 'sale.create', group: 0 },
  { id: 'caisse', label: 'Caisse', icon: 'drawer', perm: 'cash.operate', group: 0 },
  { id: 'historique', label: 'Historique', icon: 'historique', perm: 'sale.read', group: 0 },
  { id: 'revenus', label: 'Revenus', icon: 'chart', perm: 'reports.read', group: 1 },
  { id: 'club', label: 'Club', icon: 'heart', perm: 'club.manage', group: 1 },
  { id: 'produits', label: 'Produits', icon: 'produits', perm: 'catalog.write', group: 2 },
  { id: 'categories', label: 'Matières premières', icon: 'grid', perm: 'catalog.write', group: 2 },
  { id: 'stocks', label: 'Stocks', icon: 'stocks', perm: 'stock.read', group: 2 },
  { id: 'personnel', label: 'Personnel', icon: 'clock', perm: 'hr.clock', group: 3 },
  { id: 'utilisateurs', label: 'Utilisateurs', icon: 'users', perm: 'users.manage', group: 3 },
];

export function App() {
  const toast = useToast();
  const [config, setConfig] = useState<LocalConfig | null>(null);
  const [auth, setAuth] = useState<{ user: User; session: SessionInfo; start: LoginStart | null } | null>(null);
  const [editServer, setEditServer] = useState(false);

  useEffect(() => {
    void window.jarmonie.config.get().then(setConfig);
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setAuth((a) => {
        if (a) toast('warning', 'Session fermée ou expirée : veuillez vous reconnecter.');
        return null;
      });
    });
  }, [toast]);

  const logout = useCallback(() => {
    void window.jarmonie.auth.logout();
    setAuth(null);
  }, []);

  if (!config) return null;
  if (config.needsOwner) return <FirstStart onReady={() => void window.jarmonie.config.get().then(setConfig)} />;
  if (!config.apiUrl || editServer) {
    return <ServerSetup config={config} onSaved={(c) => { setConfig(c); setEditServer(false); }} onCancel={config.apiUrl ? () => setEditServer(false) : undefined} />;
  }
  if (!auth) return <LoginScreen local={config.local} onStartOver={() => void window.jarmonie.config.get().then(setConfig)} onLogin={(user, session, start) => setAuth({ user, session, start })} onEditServer={() => setEditServer(true)} />;
  return <Shell key={auth.session.id} user={auth.user} authSession={auth.session} start={auth.start} config={config} setConfig={setConfig} onLogout={logout} onUser={(user) => setAuth((a) => (a ? { ...a, user } : a))} />;
}

const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

function Shell({ user, authSession, start, config, setConfig, onLogout, onUser }: {
  user: User; authSession: SessionInfo;
  /** Données lues pendant la connexion ; null : à charger ici. */
  start: LoginStart | null;
  config: LocalConfig; setConfig: (c: LocalConfig) => void; onLogout: () => void; onUser: (u: User) => void;
}) {
  const toast = useToast();
  const [route, setRoute] = useState<Route>(() => NAV.find((n) => canDo(user, n.perm))!.id);
  // Vente en cours, conservée entre les écrans (le Shell est recréé à chaque connexion : la déconnexion la vide).
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discount, setDiscount] = useState<Discount>({ type: 'none' });
  const [customer, setCustomer] = useState<ClubLookup | null>(null);
  const [parked, setParked] = useState<ParkedSale[]>([]);
  const phone = customer?.customer.phone;
  const refreshCustomer = useCallback(async () => {
    if (!phone) return;
    const r = await call<{ found: ClubLookup | null }>('POST', '/club/lookup', { phone }).catch(() => null);
    // Client changé ou retiré pendant la lecture : sa fiche n'est pas remise dans la vente.
    if (r) setCustomer((c) => (c?.customer.phone === phone ? r.found : c));
  }, [phone]);
  const cartCount = cart.reduce((n, l) => n + l.qty, 0);
  const [settings, setSettings] = useState<ShopSettings | null>(start?.settings ?? null);
  const [categories, setCategories] = useState<Category[]>(start?.categories ?? []);
  const [products, setProducts] = useState<Product[]>(start?.products ?? []);
  const [productsLoading, setProductsLoading] = useState(!start);
  /** Catalogue jamais reçu : un écran vide ferait croire que les données ont disparu. */
  const [catalogError, setCatalogError] = useState('');
  const [cash, setCash] = useState<CashSession | null | undefined>(start?.cash);
  const [online, setOnline] = useState(true);
  const [menu, setMenu] = useState<'user' | 'alerts' | null>(null);
  const [stockFocus, setStockFocus] = useState<{ focus: StockFocus; n: number } | undefined>();
  const alerts = useStockAlerts(products, categories);
  const [dialog, setDialog] = useState<'account' | 'shop' | 'backup' | 'salary' | null>(null);
  const go = useCallback((r: Route) => { setStockFocus(undefined); setRoute(r); }, []);
  const isAdmin = canDo(user, 'catalog.write');

  /** Numéro de la dernière lecture ou modification : une réponse plus ancienne n'écrase jamais un stock plus récent. */
  const catalogVersion = useRef(0);
  const catalogBusy = useRef(false);
  const fetchCatalog = useCallback(async () => {
    const version = ++catalogVersion.current;
    const [c, p] = await Promise.all([
      // Toutes : une catégorie masquée peut aussi limiter une vente.
      call<{ categories: Category[] }>('GET', '/categories?includeInactive=true'),
      call<{ products: Product[] }>('GET', `/products${isAdmin ? '?includeInactive=true' : ''}`),
    ]);
    setCatalogError('');
    if (version !== catalogVersion.current) return;
    // Rien de changé : mêmes objets, aucun nouvel affichage.
    const keep = <T,>(next: T) => (old: T) => (JSON.stringify(old) === JSON.stringify(next) ? old : next);
    setCategories(keep(c.categories));
    setProducts(keep(p.products));
  }, [isAdmin]);

  const reloadCatalog = useCallback(async () => {
    setProductsLoading(true);
    catalogBusy.current = true;
    try {
      await fetchCatalog();
      setOnline(true);
      return true;
    } catch (e) {
      toast('error', `Catalogue indisponible : ${(e as Error).message}`);
      setCatalogError((e as Error).message);
      return false;
    } finally {
      setProductsLoading(false);
      catalogBusy.current = false;
    }
  }, [toast, fetchCatalog]);

  const refreshCatalog = useCallback(async () => {
    if (catalogBusy.current) return; // lecture demandée par l'utilisateur en cours
    await fetchCatalog().catch(() => undefined); // la perte de connexion est signalée par le contrôle du serveur
  }, [fetchCatalog]);
  const firstRoute = useRef(true);
  useEffect(() => {
    if (firstRoute.current) { firstRoute.current = false; return; }
    void refreshCatalog();
  }, [route, refreshCatalog]);

  const reloadCash = useCallback(async () => {
    // Sans accès à la caisse, son état reste inconnu : le serveur refuse la vente si elle est fermée.
    if (!canDo(user, 'cash.operate')) return setCash(undefined);
    try {
      setCash((await call<{ session: CashSession | null }>('GET', '/cash/current')).session);
    } catch {
      /* état inconnu : l'encaissement reste contrôlé par le serveur */
    }
  }, [user]);

  const checkOnline = useCallback(async () => {
    const r = await window.jarmonie.api.request('GET', '/health');
    setOnline(r.ok);
    return r.ok;
  }, []);

  // Données communes à tous les postes : un repère minuscule est demandé toutes les 4 s et au retour dans la fenêtre ;
  // catalogue, stocks, caisse et réglages ne sont relus que si un poste a enregistré quelque chose.
  const [rev, setRev] = useState(0);
  const lastRev = useRef(start?.rev);
  const syncing = useRef(false);
  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      const r = await window.jarmonie.api.request<{ rev: string }>('GET', '/sync');
      setOnline(r.ok);
      if (!r.ok || r.data.rev === lastRev.current || catalogBusy.current) return;
      await Promise.all([
        fetchCatalog(),
        reloadCash(),
        call<{ settings: ShopSettings }>('GET', '/settings').then((x) => setSettings((old) => (JSON.stringify(old) === JSON.stringify(x.settings) ? old : x.settings))),
      ]);
      lastRev.current = r.data.rev; // en cas d'échec, nouvel essai au prochain passage
      setRev((n) => n + 1);
    } catch {
      /* repris au prochain passage */
    } finally {
      syncing.current = false;
    }
  }, [fetchCatalog, reloadCash]);
  useEffect(() => {
    const t = setInterval(() => void sync(), 4_000);
    const onFocus = () => void sync();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [sync]);

  // Club : récompenses à valider, campagnes à envoyer et anniversaires du jour (responsable).
  const [club, setClub] = useState<ClubSummary | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (canDo(user, 'club.manage')) void call<ClubSummary>('GET', '/club/summary').then(setClub).catch(() => undefined);
  }, [user, rev, route, tick]);
  // Application laissée ouverte : les anniversaires et les messages du jour apparaissent aussi sans aucune vente.
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 10 * 60_000); return () => clearInterval(t); }, []);
  const clubCount = club ? club.rewardsToValidate + club.campaignsDue + club.birthdaysToday : 0;
  useClubAlerts(club, route === 'club');
  const [clubVisit, setClubVisit] = useState(0);
  const notes = alerts.list.length + clubCount;
  // Fiche de la vente en cours : points et récompenses peuvent changer sur un autre poste.
  useEffect(() => { void refreshCustomer(); }, [rev, refreshCustomer]);

  const started = useRef(!!start);
  useEffect(() => {
    if (started.current) { started.current = false; return; } // déjà reçu avec la connexion
    void reloadCatalog();
    void reloadCash();
    void call<{ settings: ShopSettings }>('GET', '/settings').then((r) => setSettings(r.settings)).catch(() => undefined);
  }, [reloadCatalog, reloadCash]);

  const items = NAV.filter((n) => canDo(user, n.perm)).map((n) => (n.id === 'personnel' && !canDo(user, 'hr.manage') ? { ...n, label: 'Pointage' } : n));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey) return;
      const item = items[e.key === '0' ? 9 : Number(e.key) - 1];
      if (item) { e.preventDefault(); go(item.id); setMenu(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, go]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('.user-menu, .nav-user, .nav-alerts')) setMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); };
  }, [menu]);

  const session: Session | null = useMemo(
    () =>
      settings && {
        user,
        authSession,
        can: (p: Permission) => canDo(user, p),
        settings,
        setSettings,
        categories,
        products,
        productsLoading,
        reloadCatalog,
        refreshCatalog,
        patchProduct: (p: Product) => {
          catalogVersion.current++;
          setProducts((list) => list.map((x) => (x.id === p.id ? p : x)));
          if (p.categories.some((c) => c.quantity > 0)) void refreshCatalog(); // le stock de ses catégories a pu changer
        },
        cash,
        reloadCash,
        online,
        rev,
        checkOnline,
        config,
        setConfig,
        cart,
        setCart,
        discount,
        setDiscount,
        customer,
        setCustomer,
        refreshCustomer,
        parked,
        setParked,
        go,
        logout: onLogout,
      },
    [cart, discount, customer, refreshCustomer, parked, settings, user, authSession, categories, products, productsLoading, reloadCatalog, refreshCatalog, cash, reloadCash, online, rev, checkOnline, config, setConfig, onLogout, go],
  );

  const missing = !!catalogError && !products.length && !categories.length && ['vente', 'produits', 'categories', 'stocks'].includes(route);
  const initials = user.displayName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="shell">
      <nav className="nav" aria-label="Navigation principale">
        <JarMark className="nav-brand" />
        {items.map((n, i) => (
          <div key={n.id} style={{ display: 'contents' }}>
            {i > 0 && items[i - 1]!.group !== n.group && <div className="nav-group" aria-hidden="true" />}
            <button className="nav-item" aria-current={route === n.id ? 'page' : undefined} onClick={() => go(n.id)}
              title={n.label}>
              <Icon name={n.icon} size={22} />
              <span className="nav-label">{n.label}</span>
              {n.id === 'vente' && cartCount > 0 && route !== 'vente' && (
                <span className="nav-badge num" aria-label={`${cartCount} article${cartCount > 1 ? 's' : ''} en attente d'encaissement`}>{cartCount}</span>
              )}
              {n.id === 'club' && clubCount > 0 && <span className="nav-badge num" aria-label={`${clubCount} à traiter au Club`}>{clubCount}</span>}
            </button>
          </div>
        ))}
        <div className="nav-spacer" />
        {(canDo(user, 'stock.read') || canDo(user, 'club.manage')) && (
          <button className="nav-alerts" onClick={() => setMenu((m) => (m === 'alerts' ? null : 'alerts'))} aria-expanded={menu === 'alerts'} aria-haspopup="dialog"
            title="Notifications" aria-label={`Notifications : ${notes}`}>
            <Icon name="bell" size={22} />
            {notes > 0 && <span className={`nav-badge num${alerts.out ? ' danger' : ''}`}>{notes}</span>}
          </button>
        )}
        <div className={`nav-status ${online ? 'online' : 'offline'}`} role="status">
          <span className="dot" aria-hidden="true" />
          {config.local ? (online ? 'Prête' : 'Arrêtée') : online ? 'En ligne' : 'Hors ligne'}
        </div>
        <button className="nav-user" onClick={() => setMenu((m) => (m === 'user' ? null : 'user'))} aria-expanded={menu === 'user'} aria-haspopup="dialog"
          title={`${user.displayName} — session`} aria-label={`Session de ${user.displayName}`}>
          {initials}
        </button>
      </nav>
      <main className="main">
        {!online && (
          <div className="banner danger" role="alert">
            <Icon name="wifiOff" />
            {config.local
              ? 'La caisse ne répond plus. Les encaissements sont suspendus : fermez puis rouvrez l’application.'
              : 'Connexion au serveur perdue. Les encaissements sont suspendus jusqu’au retour de la connexion.'}
            <button className="btn btn-sm" onClick={() => void checkOnline()}><Icon name="refresh" size={16} />Réessayer</button>
          </div>
        )}
        {!session ? (
          <div className="status-block" style={{ margin: 'auto' }}><div className="spinner" /><span className="muted">Chargement…</span></div>
        ) : (
          <SessionCtx.Provider value={session}>
            {missing && (
              <div className="status-block" role="alert" style={{ margin: 'auto', maxWidth: 520, textAlign: 'center' }}>
                <Icon name="alert" size={36} />
                <strong style={{ fontSize: '1.15rem' }}>Vos données n’ont pas pu être chargées</strong>
                <span>{catalogError}</span>
                <span className="muted">Vos produits et vos matières premières ne sont pas supprimés : seul leur affichage a échoué.</span>
                <button className="btn btn-primary" disabled={productsLoading} onClick={() => void reloadCatalog()}><Icon name="refresh" size={18} />{productsLoading ? 'Chargement…' : 'Réessayer'}</button>
              </div>
            )}
            {route === 'vente' && !missing && <PosScreen />}
            {route === 'caisse' && <CashScreen />}
            {route === 'historique' && <HistoryScreen />}
            {route === 'revenus' && <RevenueScreen />}
            {route === 'club' && <ClubScreen key={clubVisit} summary={club} />}
            {route === 'produits' && !missing && <ProductsScreen />}
            {route === 'categories' && !missing && <CategoriesScreen />}
            {route === 'stocks' && !missing && <StockScreen key={stockFocus?.n ?? 0} focus={stockFocus?.focus} />}
            {route === 'personnel' && <PersonnelScreen />}
            {route === 'utilisateurs' && <UsersScreen />}
            {menu === 'alerts' && <StockAlertsPanel list={alerts.list} todo={club?.todo ?? []} onClub={() => { setMenu(null); setClubVisit((n) => n + 1); go('club'); }} onOpen={(focus) => { setMenu(null); setStockFocus((f) => ({ focus, n: (f?.n ?? 0) + 1 })); setRoute('stocks'); }} />}
            {menu === 'user' && (
              <div className="user-menu" role="dialog" aria-label="Session utilisateur">
                <div className="head">
                  <strong>{user.displayName}</strong>
                  <span>{ROLE_LABELS[user.role]} · {user.username}</span>
                </div>
                <div className="body">
                  <div className="spread"><span className="muted">Connecté depuis</span><strong className="num">{dateTime(authSession.createdAt)}</strong></div>
                  <div className="spread"><span className="muted">Session valable jusqu’au</span><strong className="num">{dateTime(authSession.expiresAt)}</strong></div>
                  {cash !== undefined && <div className="spread"><span className="muted">Caisse</span>
                    {cash ? <span className="till-pill"><span className="dot" />Ouverte</span> : <span className="badge neutral">Fermée</span>}
                  </div>}
                </div>
                <div className="menu-links">
                  <button className="menu-link" onClick={() => { setMenu(null); setDialog('account'); }}><Icon name="user" size={18} />Mon profil</button>
                  <button className="menu-link" onClick={() => { setMenu(null); setDialog('salary'); }}><Icon name="coins" size={18} />Mon salaire</button>
                  {canDo(user, 'settings.write') && <button className="menu-link" onClick={() => { setMenu(null); setDialog('shop'); }}><Icon name="store" size={18} />Boutique et ticket</button>}
                  {config.local && canDo(user, 'users.manage') && <button className="menu-link" onClick={() => { setMenu(null); setDialog('backup'); }}><Icon name="lock" size={18} />Sauvegarde</button>}
                </div>
                <div className="foot">
                  <button className="btn btn-block btn-danger" onClick={() => { setMenu(null); onLogout(); }}>
                    <Icon name="logout" size={18} />Se déconnecter
                  </button>
                </div>
              </div>
            )}
            {dialog === 'account' && <AccountDialog onClose={() => setDialog(null)} onUpdated={onUser} />}
            {dialog === 'backup' && <BackupDialog onClose={() => setDialog(null)} />}
            {dialog === 'salary' && <MySalaryDialog onClose={() => setDialog(null)} />}
            {dialog === 'shop' && <ShopDialog onClose={() => setDialog(null)} />}
          </SessionCtx.Provider>
        )}
      </main>
    </div>
  );
}
