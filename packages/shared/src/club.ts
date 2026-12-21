import type { Millimes } from './money.js';

/** Club Jar'Monie : règles partagées entre la caisse et le serveur. */

// ---------- Canaux et accords ----------
export const CHANNELS = ['whatsapp', 'sms', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };
/** Phrase présentée au client et conservée avec son accord. */
export const consentWording = (channel: Channel, shopName: string) =>
  `J’accepte de recevoir les nouveautés et les offres de ${shopName} par ${CHANNEL_LABELS[channel]}. Je peux me désinscrire à tout moment.`;

// ---------- Téléphone ----------
/** Numéro au format international (+216…), ou null s'il est invalide. Sans indicatif : numéro tunisien à 8 chiffres. */
export function normalizePhone(input: string): string | null {
  let s = input.replace(/[\s.\-()\/\u00a0\u202f]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (/^[2-9]\d{7}$/.test(s)) return `+216${s}`;
  if (/^216[2-9]\d{7}$/.test(s)) return `+${s}`;
  if (s.startsWith('+216')) return /^\+216[2-9]\d{7}$/.test(s) ? s : null;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/** « 20 123 456 » en Tunisie, « +33612345678 » ailleurs. */
export function formatPhone(phone: string): string {
  const tn = /^\+216(\d{2})(\d{3})(\d{3})$/.exec(phone);
  return tn ? `${tn[1]} ${tn[2]} ${tn[3]}` : phone;
}

// ---------- Anniversaire ----------
export const daysInMonth = (month: number) => (month === 2 ? 29 : [4, 6, 9, 11].includes(month) ? 30 : 31);
/** Un message d'anniversaire peut encore partir quelques jours après la date (boutique fermée). */
export const BIRTHDAY_LATE_DAYS = 3;

/** Anniversaire le plus proche de today (AAAA-MM-JJ) : inDays < 0 s'il vient de passer. 29 février : fêté le 28 les autres années. */
export function nextBirthday(day: number, month: number, today: string): { date: string; year: number; inDays: number } {
  const base = Date.parse(`${today}T00:00:00Z`);
  const y = Number(today.slice(0, 4));
  for (const year of [y - 1, y, y + 1]) {
    const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
    const t = Date.UTC(year, month - 1, month === 2 && day === 29 && !leap ? 28 : day);
    const inDays = Math.round((t - base) / 86_400_000);
    if (inDays >= -BIRTHDAY_LATE_DAYS) return { date: new Date(t).toISOString().slice(0, 10), year, inDays };
  }
  throw new RangeError('Date invalide');
}

// ---------- Réglages ----------
export interface ClubSettings {
  /** Achats éligibles nécessaires pour une remise (100 DT). */
  pointsBlock: Millimes;
  /** Remise accordée à chaque fois (3 DT). */
  pointsValue: Millimes;
  birthdayMessage: string;
  /** Ajoutée à la fin de chaque message. */
  optOutText: string;
}
export const DEFAULT_CLUB_SETTINGS: ClubSettings = {
  pointsBlock: 100_000,
  pointsValue: 3_000,
  birthdayMessage: 'Joyeux anniversaire {prenom} ! Toute l’équipe {boutique} vous souhaite une très belle journée. Au plaisir de vous revoir bientôt.',
  optOutText: 'Pour ne plus recevoir nos messages, dites-le-nous : {telephone}.',
};

/** Montant lisible par tous : « 300 DT », « 12,500 DT ». */
export const formatDT = (m: Millimes) => `${(m / 1000).toLocaleString('fr-FR', { minimumFractionDigits: m % 1000 ? 3 : 0, maximumFractionDigits: 3 })} DT`;

// ---------- Points ----------
/** Points affichés : 1 point par dinar net payé. */
export const pointsOf = (balance: Millimes) => Math.floor(balance / 1000);
/** Nombre de remises utilisables : limité par le solde et par le montant du panier. */
export const pointsBlocks = (balance: Millimes, s: Pick<ClubSettings, 'pointsBlock' | 'pointsValue'>, subtotal = Number.MAX_SAFE_INTEGER) =>
  Math.max(0, Math.min(Math.floor(balance / s.pointsBlock), Math.floor(subtotal / s.pointsValue)));

// ---------- Retours ----------
/**
 * Montant à rembourser quand les articles rendus passent de `before` à `after` (valeurs avant remise du ticket).
 * La remise est répartie en proportion ; rendre tout le ticket rembourse exactement ce qui a été payé.
 */
export function refundDue(sale: { subtotal: Millimes; total: Millimes }, before: Millimes, after: Millimes): Millimes {
  if (sale.subtotal === 0) return 0;
  // Entiers longs : le produit de deux montants peut dépasser la précision d'un nombre.
  const upTo = (gross: Millimes) => Number((BigInt(sale.total) * BigInt(gross)) / BigInt(sale.subtotal));
  return upTo(after) - upTo(before);
}

// ---------- Fiche client ----------
export interface ClubCustomerInput {
  firstName: string;
  phone: string;
  email: string | null;
  area: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  deliveryAddress: string | null;
  channels: Channel[];
}

export interface ClubCustomer extends ClubCustomerInput {
  id: number;
  createdAt: string;
  /** Achats cumulés, retours déduits. */
  net: Millimes;
  /** Tickets payés, sauf ceux entièrement retournés. */
  visits: number;
  lastVisitAt: string | null;
  /** Achats éligibles pas encore convertis en remise (négatif : points repris par un retour). */
  balance: Millimes;
  rewardsUsed: number;
}

/** Ce que la caisse reçoit pour un numéro de téléphone. */
export interface ClubLookup {
  customer: ClubCustomer;
  settings: Pick<ClubSettings, 'pointsBlock' | 'pointsValue'>;
  /** Récompenses en cours (à valider, validées ou proposées) et déjà reçues. */
  rewards: ClubReward[];
}

// ---------- Paliers et récompenses ----------
export interface ClubTier {
  id: number;
  name: string;
  threshold: Millimes;
  days: number;
  repeatable: boolean;
  active: boolean;
  rewardsCount: number;
}

export type RewardStatus = 'signalee' | 'validee' | 'proposee' | 'utilisee' | 'annulee';
export type RewardKind = 'cadeau' | 'montant' | 'pourcentage';
export const REWARD_STATUS_LABELS: Record<RewardStatus, string> = {
  signalee: 'Cadeau à choisir', validee: 'À annoncer au client', proposee: 'Client prévenu', utilisee: 'Donné', annulee: 'Annulé',
};
export const REWARD_KIND_LABELS: Record<RewardKind, string> = { montant: 'Remise en dinars', cadeau: 'Produit offert', pourcentage: 'Remise en %' };

export interface ClubReward {
  id: number;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  tierName: string;
  threshold: Millimes;
  days: number;
  reachedAt: string;
  ticketNumber: string;
  /** Cumul net de la période quand le palier a été atteint. */
  net: Millimes;
  status: RewardStatus;
  kind: RewardKind | null;
  label: string | null;
  /** Millimes (montant) ou pour cent (pourcentage). */
  value: number | null;
  decidedBy: string | null;
  decidedAt: string | null;
  proposedBy: string | null;
  proposedAt: string | null;
  usedBy: string | null;
  usedAt: string | null;
  usedTicket: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  underThreshold: boolean;
}

/** Club sur un ticket : identique à chaque réimpression. */
export interface SaleClub {
  customerId: number;
  firstName: string;
  /** Points gagnés par cette vente et solde juste après. */
  earned: number;
  points: number;
  /** Paliers atteints grâce à cette vente. */
  reached: string[];
}

export interface PointsEntry {
  id: number;
  kind: 'achat' | 'remise' | 'retour' | 'annulation' | 'ajustement';
  delta: Millimes;
  ticketNumber: string | null;
  userName: string | null;
  note: string | null;
  createdAt: string;
}
export const POINTS_LABELS: Record<PointsEntry['kind'], string> = {
  achat: 'Achat', remise: 'Points utilisés', retour: 'Retour', annulation: 'Points rendus', ajustement: 'Correction',
};

export interface ConsentEntry {
  id: number;
  channel: Channel;
  granted: boolean;
  wording: string;
  userName: string | null;
  createdAt: string;
}

export interface ClubCustomerDetail {
  customer: ClubCustomer;
  sales: { id: number; ticketNumber: string; createdAt: string; total: Millimes; refunded: Millimes }[];
  rewards: ClubReward[];
  points: PointsEntry[];
  consents: ConsentEntry[];
}

// ---------- Messages ----------
export const OCCASIONS = ['nouveaute', 'offre', 'ramadan', 'aid', 'fin_annee', 'autre'] as const;
export type Occasion = (typeof OCCASIONS)[number];
export const OCCASION_LABELS: Record<Occasion, string> = {
  nouveaute: 'Nouveau produit', offre: 'Offre', ramadan: 'Ramadan', aid: 'Aïd', fin_annee: 'Fêtes de fin d’année', autre: 'Autre',
};
/** Textes proposés, à adapter. Aucun ne suppose la religion du client. */
export const OCCASION_TEMPLATES: Record<Occasion, string> = {
  nouveaute: 'Bonjour {prenom}, une nouveauté vient d’arriver chez {boutique} : [nom du produit]. Venez la découvrir en boutique !',
  offre: 'Bonjour {prenom}, profitez de notre offre chez {boutique} : [votre offre], jusqu’au [date].',
  ramadan: 'Bonjour {prenom}, {boutique} a préparé sa sélection pour le mois de Ramadan. Venez la découvrir en boutique !',
  aid: 'Bonjour {prenom}, pour l’Aïd, {boutique} a préparé des coffrets à partager ou à offrir. Venez les découvrir !',
  fin_annee: 'Bonjour {prenom}, pour les fêtes de fin d’année, {boutique} a préparé des idées cadeaux gourmandes. À bientôt en boutique !',
  autre: 'Bonjour {prenom}, ',
};

export type CampaignStatus = 'brouillon' | 'validee' | 'terminee' | 'annulee';
export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = { brouillon: 'Brouillon', validee: 'Programmée', terminee: 'Terminée', annulee: 'Annulée' };
/** envoi : confié au service d'envoi, sans réponse pour l'instant. echec : refusé, peut être renvoyé. */
export type MessageStatus = 'prevu' | 'envoi' | 'envoye' | 'echec' | 'ignore' | 'desinscrit';
export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  prevu: 'À envoyer', envoi: 'À vérifier', envoye: 'Envoyé', echec: 'Pas envoyé', ignore: 'Écarté', desinscrit: 'Désinscrit',
};
/** Messages d'une campagne qui attendent encore une action. */
export const leftToSend = (c: Record<MessageStatus, number>) => c.prevu + c.envoi + c.echec;

export interface Campaign {
  id: number;
  name: string;
  occasion: Occasion;
  channels: Channel[];
  subject: string | null;
  body: string;
  /** AAAA-MM-JJ, à l'heure de Tunis. */
  sendOn: string;
  status: CampaignStatus;
  validatedBy: string | null;
  validatedAt: string | null;
  counts: Record<MessageStatus, number>;
}

/** Client joignable par une campagne, avec le message tel qu'il le recevra. */
export interface AudienceMember { customerId: number; firstName: string; phone: string; area: string | null; channel: Channel; address: string; text: string }

export interface CampaignMessage {
  id: number;
  customerId: number;
  firstName: string;
  phone: string | null;
  channel: Channel;
  status: MessageStatus;
  /** Raison du dernier échec. */
  error: string | null;
  text: string;
  sentAt: string | null;
  sentBy: string | null;
}

/** Message prêt à ouvrir dans WhatsApp, le SMS ou l'email. */
export interface OutgoingMessage { id: number; channel: Channel; address: string; subject: string | null; text: string }

export interface BirthdayRow {
  customerId: number;
  firstName: string;
  phone: string;
  date: string;
  inDays: number;
  /** null : le client n'accepte aucun canal, aucun message ne peut partir. */
  channel: Channel | null;
  text: string;
  messageId: number | null;
  status: MessageStatus | null;
  error: string | null;
}

/**
 * Résultat d'un envoi en un clic. manual : ce canal n'est pas encore activé, le message est à envoyer soi-même.
 * stop : problème de compte, inutile de continuer avec les clients suivants.
 */
export type SendOutcome =
  | { status: 'envoye'; channel: Channel }
  | { status: 'echec' | 'envoi'; channel: Channel; error: string; stop: boolean }
  | { status: 'manual'; message: OutgoingMessage };

/** Canaux qui partent en un clic. WhatsApp reste gratuit : le message s'ouvre déjà écrit et l'utilisateur appuie sur Envoyer. */
export interface MessagingStatus { ready: Record<Channel, boolean> }

/** Une chose à faire au Club : ligne de la cloche. key est stable tant que la chose reste à faire. */
export interface ClubTodo { key: string; kind: 'cadeau' | 'anniversaire' | 'message' | 'echec'; title: string; detail: string }
export interface ClubSummary { rewardsToValidate: number; campaignsDue: number; birthdaysToday: number; todo: ClubTodo[] }

/** Première page du Club, en une seule demande. */
export interface ClubHome {
  /** Cadeaux à choisir. */
  rewards: ClubReward[];
  /** Messages prévus dont la date est arrivée. */
  campaigns: Campaign[];
  birthdays: BirthdayRow[];
  settings: ClubSettings;
  tiers: ClubTier[];
}

/** Remplace {prenom}, {boutique} et {telephone}, puis ajoute la phrase de désinscription. */
export function renderMessage(body: string, v: { firstName: string; shopName: string; optOut: string; phone: string }): string {
  const fill = (s: string) => s.replace(/\{prenom\}/gi, () => v.firstName).replace(/\{boutique\}/gi, () => v.shopName)
    // Boutique sans téléphone : « dites-le-nous en boutique ».
    .replace(/\s*:?\s*\{telephone\}/gi, (x) => (v.phone ? x.replace(/\{telephone\}/i, () => v.phone) : ' en boutique')).trim();
  return `${fill(body)}\n\n${fill(v.optOut)}`;
}

/** Canal utilisé : un seul message par client, dans l'ordre WhatsApp, SMS, email. */
export const pickChannel = (wanted: readonly Channel[], accepted: readonly Channel[]): Channel | null =>
  CHANNELS.find((c) => wanted.includes(c) && accepted.includes(c)) ?? null;

/** Lien qui ouvre le message prérempli dans l'application du canal. */
export function messageLink(m: Pick<OutgoingMessage, 'channel' | 'address' | 'subject' | 'text'>): string {
  const text = encodeURIComponent(m.text);
  if (m.channel === 'whatsapp') return `https://wa.me/${m.address.replace(/\D/g, '')}?text=${text}`;
  if (m.channel === 'sms') return `sms:${m.address}?body=${text}`;
  return `mailto:${encodeURIComponent(m.address).replace('%40', '@')}?subject=${encodeURIComponent(m.subject ?? '')}&body=${text.replace(/%0A/g, '%0D%0A')}`;
}
