import type { Discount, Millimes } from './money.js';
import type { Permission, Role } from './permissions.js';
import type { SaleClub } from './club.js';

export interface User {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  active: boolean;
  /** Autorisations choisies par l'administrateur ; null : celles du rôle. */
  permissions: Permission[] | null;
}

/** Compte vu par l'administrateur (gestion des utilisateurs). */
export interface UserSummary extends User {
  createdAt: string;
  /** Dernière activité connue (toutes sessions confondues). */
  lastSeenAt: string | null;
  openSessions: number;
  salesCount: number;
}

/** Compte connecté (« Mon profil »). */
export interface AccountProfile {
  createdAt: string;
  salesCount: number;
  salesToday: number;
  openSessions: number;
}

/** Ventes d'un produit, toutes périodes confondues. */
export interface ProductStats {
  salesCount: number;
  quantitySold: number;
  /** Montant des lignes, avant remise éventuelle du ticket. */
  amount: Millimes;
  lastSaleAt: string | null;
}

/** Teintes de catégorie, toutes dérivées de la charte du logotype (olive, doré, beige, anthracite). */
export const CATEGORY_COLORS = ['olive', 'gold', 'sage', 'sand', 'ink'] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export interface Category {
  id: number;
  name: string;
  sortOrder: number;
  color: CategoryColor;
  imageUrl: string | null;
  active: boolean;
  /** Unité proposée aux produits de la catégorie ; null : à la pièce. */
  unit: string | null;
  /** Stock commun aux produits de la catégorie, dans son unité ; null : non suivi. */
  stock: number | null;
  lowStockThreshold: number;
  /** Plus petite quantité consommée par un article en vente ; null : aucun produit ne la consomme. */
  smallestUse: number | null;
  /** Nombre de produits rattachés (actifs ou non). */
  productCount: number;
}

/** Session de connexion côté serveur (révocable). */
export interface AuthSession {
  id: string;
  userId: number;
  userName: string;
  role: Role;
  station: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

export type CashMovementKind = 'entree' | 'sortie';

export interface CashMovement {
  id: number;
  kind: CashMovementKind;
  amount: Millimes;
  reason: string;
  userName: string;
  createdAt: string;
}

/** Session de caisse (ouverture → clôture) avec ses totaux calculés par le serveur. */
export interface CashSession {
  id: number;
  status: 'ouverte' | 'cloturee';
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
  openingFloat: Millimes;
  salesCount: number;
  salesTotal: Millimes;
  cashSales: Millimes;
  cardSales: Millimes;
  discounts: Millimes;
  cashIn: Millimes;
  cashOut: Millimes;
  /** Remboursements faits pendant la session (retours). */
  refundsCount: number;
  cashRefunds: Millimes;
  cardRefunds: Millimes;
  /** Fond + ventes espèces + entrées − sorties − retours remboursés en espèces. */
  expectedCash: Millimes;
  countedCash: Millimes | null;
  /** Compté − attendu (négatif : manque en caisse). */
  difference: Millimes | null;
  note: string | null;
}

export interface CashReport {
  session: CashSession;
  movements: CashMovement[];
  byCashier: { name: string; count: number; total: Millimes }[];
  topProducts: { name: string; variant: string | null; quantity: number; total: Millimes }[];
}

export interface RevenueReport {
  from: string;
  to: string;
  summary: {
    count: number;
    total: Millimes;
    discounts: Millimes;
    cash: Millimes;
    card: Millimes;
    items: number;
    averageBasket: Millimes;
    /** Retours remboursés pendant la période (non déduits du total). */
    refunds: Millimes;
    refundsCount: number;
  };
  /** Même durée, juste avant la période demandée. */
  previous: { count: number; total: Millimes };
  daily: { day: string; total: Millimes; count: number; cash: Millimes; card: Millimes }[];
  hourly: { hour: number; total: Millimes; count: number }[];
  byCategory: { name: string; color: CategoryColor | null; total: Millimes; quantity: number }[];
  topProducts: { name: string; variant: string | null; quantity: number; total: Millimes }[];
  byCashier: { name: string; count: number; total: Millimes }[];
  cashMovements: { in: Millimes; out: Millimes };
}

/** Catégorie d'un produit et quantité retirée de son stock par article vendu. */
export interface ProductCategory {
  categoryId: number;
  name: string;
  unit: string | null;
  quantity: number;
  /** Déjà prélevé dans la catégorie pour les articles en stock. */
  drawn: number;
}

export interface Product {
  id: number;
  sku: string;
  barcode: string | null;
  name: string;
  variant: string | null;
  /** Famille du produit (« Miel », « Épices »…) : regroupe les produits pour la recherche. null : aucune. */
  family: string | null;
  /** Catégories du produit, la principale en premier. */
  categories: ProductCategory[];
  /** Catégorie principale. */
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: CategoryColor | null;
  price: Millimes;
  /** Prix d'achat d'un article, avant remise fournisseur. null : inconnu, ou masqué (compte sans accès au catalogue). */
  purchasePrice: Millimes | null;
  /** Remise fournisseur sur un article, en millimes. Prix d'achat net = purchasePrice − purchaseDiscount. */
  purchaseDiscount: Millimes;
  /** Dans l'unité du produit (en grammes pour g et kg, en millilitres pour ml et L), ou en pièces si unit est null. */
  stock: number;
  unit: string | null;
  /** Quantité retirée du stock par article vendu (1 à la pièce). */
  unitQuantity: number;
  trackStock: boolean;
  /** Stock des catégories prélevé à l'entrée en stock (true) ou à chaque vente (false). Sans effet si le stock du produit n'est pas suivi. */
  drawOnStock: boolean;
  lowStockThreshold: number;
  imageUrl: string | null;
  active: boolean;
  updatedAt: string;
}

export type PaymentMethod = 'especes' | 'carte';

export interface CheckoutLineInput {
  productId: number;
  quantity: number;
}

export interface CheckoutRequest {
  idempotencyKey: string;
  lines: CheckoutLineInput[];
  discount: Discount;
  payment:
    | { method: 'especes'; cashReceived: Millimes }
    | { method: 'carte'; cardReference?: string | null };
  /** Client du Club, s'il s'est fait connaître. Aucune fiche n'est nécessaire pour acheter. */
  customerId?: number | null;
  /** Total affiché au caissier : le serveur refuse si son propre calcul diffère. */
  expectedTotal: Millimes;
}

export interface SaleLine {
  id: number;
  productId: number;
  name: string;
  variant: string | null;
  sku: string;
  unitPrice: Millimes;
  quantity: number;
  /** Articles déjà retournés. */
  returned: number;
  lineTotal: Millimes;
}

export interface SaleReturn {
  id: number;
  returnNumber: string;
  createdAt: string;
  userName: string;
  method: PaymentMethod;
  amount: Millimes;
  restocked: boolean;
  reason: string;
  lines: { name: string; variant: string | null; quantity: number }[];
}

export interface ReturnRequest {
  idempotencyKey: string;
  lines: { lineId: number; quantity: number }[];
  method: PaymentMethod;
  restock: boolean;
  reason: string;
  /** Remboursement affiché au caissier : le serveur refuse si son propre calcul diffère. */
  expectedRefund: Millimes;
}

export interface Sale {
  id: number;
  ticketNumber: string;
  idempotencyKey: string;
  createdAt: string;
  cashier: { id: number; displayName: string };
  lines: SaleLine[];
  subtotal: Millimes;
  discount: Millimes;
  discountLabel: string | null;
  total: Millimes;
  payment: {
    method: PaymentMethod;
    cashReceived: Millimes | null;
    change: Millimes | null;
    cardReference: string | null;
  };
  /** Montant remboursé et valeur des articles rendus (avant remise). */
  refunded: Millimes;
  returnedValue: Millimes;
  returns: SaleReturn[];
  /** null : vente sans fiche client. */
  club: SaleClub | null;
}

export interface CheckoutResponse {
  sale: Sale;
  /** true si la vente existait déjà pour cette clé d'idempotence (réponse rejouée). */
  replayed: boolean;
}

export interface StockMovement {
  id: number;
  /** Un mouvement concerne un produit ou une catégorie. */
  productId: number | null;
  categoryId: number | null;
  /** Nom du produit, ou « Catégorie … ». */
  productName: string;
  delta: number;
  /** Unité du produit au moment du mouvement. */
  unit: string | null;
  /** fabrication : catégorie utilisée par des articles entrés en stock (négatif) ou rendue par des articles retirés (positif). */
  reason: 'vente' | 'reapprovisionnement' | 'ajustement' | 'inventaire' | 'fabrication' | 'retour';
  saleTicket: string | null;
  userName: string | null;
  note: string | null;
  /** Réapprovisionnement : prix d'achat net d'un article de cette livraison. null : non saisi, ou masqué. */
  unitCost: Millimes | null;
  createdAt: string;
}

export interface ShopSettings {
  shopName: string;
  addressLines: string[];
  phone: string;
  taxId: string;
  ticketFooter: string;
  /** Remise maximale autorisée à un caissier, en % entier. */
  cashierMaxDiscountPercent: number;
  /** Remise accordée contre un ticket de réduction, en % entier (0 : désactivé). */
  couponPercent: number;
}

export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'INSUFFICIENT_STOCK'
  | 'TOTAL_MISMATCH'
  | 'DISCOUNT_NOT_ALLOWED'
  | 'INSUFFICIENT_CASH'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PRODUCT_UNAVAILABLE'
  | 'CASH_CLOSED'
  | 'UPLOAD_FAILED'
  | 'PHOTOS_DISABLED'
  | 'CONFLICT'
  | 'INTERNAL';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

export interface InsufficientStockDetail {
  productId: number;
  name: string;
  /** Demandé et disponible, en articles. */
  requested: number;
  available: number;
  /** Renseigné quand c'est le stock d'une catégorie qui manque. */
  category?: string;
}

/** Données du premier écran, renvoyées avec la connexion pour l'afficher sans attente. */
export interface LoginStart {
  /** Numéro de modification des données au moment de la lecture (voir GET /sync). */
  rev?: string;
  settings: ShopSettings;
  categories: Category[];
  products: Product[];
  /** Absent : le compte n'a pas accès à la caisse. */
  cash?: CashSession | null;
}
