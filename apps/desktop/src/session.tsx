import { createContext, useContext, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { CashSession, Category, ClubLookup, Discount, Permission, Product, ShopSettings, User } from '@jarmonie/shared';
import type { LocalConfig, SessionInfo } from './env';

export type Route = 'vente' | 'caisse' | 'historique' | 'revenus' | 'club' | 'produits' | 'categories' | 'stocks' | 'personnel' | 'utilisateurs';

/** Ligne du panier : conservée par la session tant que la vente n'est pas encaissée. */
export interface CartLine { productId: number; qty: number }
/** Vente mise en attente : le client est parti chercher un article, on sert le suivant puis on la reprend. */
export interface ParkedSale { id: number; lines: CartLine[]; discount: Discount; customer: ClubLookup | null; parkedAt: string }
/** Nombre de ventes en attente en même temps. */
export const MAX_PARKED = 3;

export interface Session {
  user: User;
  /** Session de connexion ouverte côté serveur. */
  authSession: SessionInfo;
  can: (p: Permission) => boolean;
  settings: ShopSettings;
  setSettings: (s: ShopSettings) => void;
  categories: Category[];
  products: Product[];
  productsLoading: boolean;
  /** Renvoie false en cas d'échec (déjà signalé à l'utilisateur). */
  reloadCatalog: () => Promise<boolean>;
  /** Relecture discrète des stocks (sans message ni indicateur). */
  refreshCatalog: () => Promise<void>;
  patchProduct: (p: Product) => void;
  /** Session de caisse ouverte (null : caisse fermée, undefined : état inconnu). */
  cash: CashSession | null | undefined;
  reloadCash: () => Promise<void>;
  online: boolean;
  /** Change quand une donnée est enregistrée sur un poste, quel qu'il soit (voir useSync). */
  rev: number;
  checkOnline: () => Promise<boolean>;
  config: LocalConfig;
  setConfig: (c: LocalConfig) => void;
  /** Vente en cours : survit aux changements d'écran, vidée à l'encaissement ou à la déconnexion. */
  cart: CartLine[];
  setCart: Dispatch<SetStateAction<CartLine[]>>;
  discount: Discount;
  setDiscount: Dispatch<SetStateAction<Discount>>;
  /** Client du Club de la vente en cours ; null : vente sans fiche. */
  customer: ClubLookup | null;
  setCustomer: Dispatch<SetStateAction<ClubLookup | null>>;
  refreshCustomer: () => Promise<void>;
  /** Ventes en attente (au plus MAX_PARKED) : survivent aux changements d'écran, vidées à la déconnexion. */
  parked: ParkedSale[];
  setParked: Dispatch<SetStateAction<ParkedSale[]>>;
  go: (r: Route) => void;
  logout: () => void;
}

/** Relit les données d'un écran quand un autre poste (ou celui-ci) a enregistré quelque chose. */
export function useSync(reload: () => unknown) {
  const { rev } = useSession();
  const latest = useRef(reload);
  latest.current = reload;
  const seen = useRef(rev);
  useEffect(() => {
    if (seen.current === rev) return;
    seen.current = rev;
    void latest.current();
  }, [rev]);
}

export const SessionCtx = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('Session absente');
  return s;
}
