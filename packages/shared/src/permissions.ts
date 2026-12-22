export type Role = 'admin' | 'caissier';

export type Permission =
  | 'sale.create'
  | 'sale.read'
  | 'sale.discount'
  | 'sale.discount.unlimited'
  /** Reprendre des articles vendus et rembourser le client. */
  | 'sale.refund'
  | 'catalog.read'
  | 'catalog.write'
  | 'stock.read'
  | 'stock.write'
  | 'settings.write'
  | 'users.manage'
  /** Ouvrir / clôturer la caisse, saisir des entrées et sorties d'espèces. */
  | 'cash.operate'
  /** Consulter l'historique des sessions de caisse et leurs rapports Z. */
  | 'cash.manage'
  /** Tableau de bord des revenus. */
  | 'reports.read'
  /** Voir et fermer les sessions de connexion des utilisateurs. */
  | 'sessions.manage'
  /** Pointer son arrivée et son départ (avec son code personnel). */
  | 'hr.clock'
  /** Employés, salaires, correction des pointages, congés. */
  | 'hr.manage'
  /** Paie : salaires, primes, avances, récapitulatif et paramètres de paie. Réservé à l'administrateur (jamais accordable). */
  | 'pay.manage'
  /** Club : liste complète et exports, paliers, récompenses, messages. Réservé à l'administrateur (jamais accordable). */
  | 'club.manage';

/** Toujours accordées à un compte actif. */
const BASE: readonly Permission[] = ['catalog.read', 'hr.clock'];

/** Autorisations qu'un administrateur peut donner à un caissier. Comptes et sessions restent réservés aux administrateurs. */
export const GRANTS: readonly { perm: Permission; label: string; hint: string }[] = [
  { perm: 'sale.create', label: 'Vendre', hint: 'Écran de vente et encaissement' },
  { perm: 'sale.discount', label: 'Faire une remise', hint: 'Jusqu’au plafond, et ticket de réduction' },
  { perm: 'sale.discount.unlimited', label: 'Remise sans plafond', hint: 'Dépasse la limite des caissiers' },
  { perm: 'sale.read', label: 'Historique des ventes', hint: 'Consulter et réimprimer ses propres tickets' },
  { perm: 'sale.refund', label: 'Enregistrer un retour', hint: 'Rembourser un article de ses propres tickets' },
  { perm: 'cash.operate', label: 'Gérer la caisse', hint: 'Ouverture, clôture, entrées et sorties' },
  { perm: 'cash.manage', label: 'Historique des caisses', hint: 'Rapports Z des jours passés' },
  { perm: 'stock.read', label: 'Voir les stocks', hint: 'Quantités, mouvements et alertes' },
  { perm: 'stock.write', label: 'Modifier les stocks', hint: 'Réapprovisionnement et inventaire' },
  { perm: 'catalog.write', label: 'Modifier le catalogue', hint: 'Produits, prix, matières premières et photos' },
  { perm: 'reports.read', label: 'Voir les revenus', hint: 'Chiffre d’affaires et statistiques' },
  { perm: 'hr.manage', label: 'Gérer le personnel', hint: 'Employés, salaires, pointages et congés' },
  { perm: 'settings.write', label: 'Boutique et ticket', hint: 'Adresse, message du ticket, remises' },
];

/** Une autorisation entraîne celles dont son écran a besoin. */
const IMPLIES: Partial<Record<Permission, readonly Permission[]>> = {
  'sale.create': ['sale.read'],
  'sale.discount': ['sale.create', 'sale.read'],
  'sale.discount.unlimited': ['sale.discount', 'sale.create', 'sale.read'],
  'sale.refund': ['sale.read'],
  'cash.manage': ['cash.operate'],
  'stock.write': ['stock.read'],
  'catalog.write': ['stock.read'],
};

/** Liste complète et sans doublon, dans l'ordre de GRANTS ; ignore ce qui n'est pas accordable. */
export function normalizeGrants(list: readonly Permission[]): Permission[] {
  const wanted = new Set(list.flatMap((p) => [p, ...(IMPLIES[p] ?? [])]));
  return GRANTS.map((g) => g.perm).filter((p) => wanted.has(p));
}

/** Coche ou décoche une autorisation : ajoute celles qu'elle exige, retire celles qui dépendaient d'elle. */
export function toggleGrant(list: readonly Permission[], perm: Permission): Permission[] {
  return list.includes(perm) ? list.filter((p) => p !== perm && !IMPLIES[p]?.includes(perm)) : normalizeGrants([...list, perm]);
}

export const CASHIER_DEFAULT: readonly Permission[] = ['sale.create', 'sale.discount', 'sale.read', 'cash.operate', 'stock.read'];

/** permissions null ou absentes : celles du rôle. Un administrateur a toujours tous les droits. */
export function can(user: { role: Role; permissions?: readonly Permission[] | null }, perm: Permission): boolean {
  if (user.role === 'admin') return true;
  return BASE.includes(perm) || (user.permissions ?? CASHIER_DEFAULT).includes(perm);
}

export const ROLE_LABELS: Record<Role, string> = { admin: 'Administrateur', caissier: 'Caissier' };
