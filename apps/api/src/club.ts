import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  can, CHANNELS, consentWording, daysInMonth, formatDT, nextBirthday, normalizePhone, OCCASIONS, pickChannel, pointsOf, renderMessage,
  type AudienceMember, type BirthdayRow, type Campaign, type CampaignMessage, type Channel, type ClubCustomer, type ClubCustomerDetail,
  type ClubCustomerInput, type ClubHome, type ClubLookup, type ClubReward, type ClubSettings, type ClubSummary, type ClubTier, type ClubTodo, type MessageStatus,
  type MessagingStatus, type OutgoingMessage, type SendOutcome,
} from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { isUniqueViolation, withTransaction } from './db.js';
import { requirePermission, type AuthUser } from './auth.js';
import { ApiError } from './errors.js';
import { balanceOf, chargeReward, getClubSettings, lockCustomer } from './loyalty.js';
import { deliver, readyChannels, type MessagingConfig } from './messaging.js';
import { getSettings } from './settings.js';

type Db = Pool | PoolClient;
type Row = Record<string, any>;

const at = (d: unknown) => new Date(d as string).toISOString();
const iso = (d: unknown) => (d ? at(d) : null);
const todayTunis = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());

// ---------- Contrôle des saisies ----------
const idParam = z.object({ id: z.coerce.number().int().positive() });
const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const phoneField = z.string().max(40).transform((v, ctx) => {
  const phone = normalizePhone(v);
  if (!phone) ctx.addIssue({ code: 'custom', message: 'numéro invalide (8 chiffres, ou +indicatif pour l’étranger)' });
  return phone ?? z.NEVER;
});
const channelList = z.array(z.enum(CHANNELS)).max(3).transform((l) => CHANNELS.filter((c) => l.includes(c)));
const millimes = z.number().int().min(1).max(1_000_000_000);

const customerBody = z.object({
  firstName: z.string().trim().min(1, 'obligatoire').max(60),
  phone: phoneField,
  email: optional(120).refine((v) => !v || z.email().safeParse(v).success, 'adresse invalide'),
  area: optional(80),
  birthDay: z.number().int().min(1).max(31).nullish().transform((v) => v ?? null),
  birthMonth: z.number().int().min(1).max(12).nullish().transform((v) => v ?? null),
  deliveryAddress: optional(300),
  channels: channelList.default([]),
}).superRefine((b, ctx) => {
  if ((b.birthDay === null) !== (b.birthMonth === null)) ctx.addIssue({ code: 'custom', path: ['anniversaire'], message: 'indiquez le jour et le mois' });
  else if (b.birthDay && b.birthDay > daysInMonth(b.birthMonth!)) ctx.addIssue({ code: 'custom', path: ['anniversaire'], message: 'cette date n’existe pas' });
  if (b.channels.includes('email') && !b.email) ctx.addIssue({ code: 'custom', path: ['email'], message: 'adresse nécessaire pour recevoir des emails' });
});

const tierBody = z.object({
  name: z.string().trim().min(1).max(60),
  threshold: millimes,
  days: z.number().int().min(1).max(730),
  repeatable: z.boolean().default(false),
  active: z.boolean().default(true),
});
const campaignBody = z.object({
  name: z.string().trim().min(1, 'obligatoire').max(80),
  occasion: z.enum(OCCASIONS),
  channels: channelList.refine((l) => l.length > 0, 'choisissez au moins un canal'),
  subject: optional(120),
  body: z.string().trim().min(1, 'obligatoire').max(1000),
  sendOn: z.iso.date(),
}).refine((b) => !b.channels.includes('email') || b.subject, { path: ['objet'], message: 'obligatoire pour les emails' });
const settingsBody = z.object({
  pointsBlock: millimes,
  pointsValue: millimes,
  birthdayMessage: z.string().trim().min(1).max(1000),
  optOutText: z.string().trim().min(1, 'obligatoire').max(160),
}).refine((s) => s.pointsValue < s.pointsBlock, { path: ['remise'], message: 'elle doit être inférieure aux achats demandés' });

// ---------- Lecture ----------
const CUSTOMER_SELECT = `
  SELECT c.*, coalesce(v.net, 0)::bigint AS net, coalesce(v.visits, 0)::int AS visits, v.last_visit,
         coalesce(p.balance, 0)::bigint AS balance, coalesce(w.used, 0)::int AS rewards_used
  FROM customers c
  LEFT JOIN LATERAL (
    SELECT sum(total_millimes - refunded_millimes) AS net, count(*) FILTER (WHERE returned_millimes < subtotal_millimes) AS visits, max(created_at) AS last_visit
    FROM sales WHERE customer_id = c.id
  ) v ON true
  LEFT JOIN LATERAL (SELECT sum(delta_millimes) AS balance FROM club_points WHERE customer_id = c.id) p ON true
  LEFT JOIN LATERAL (SELECT count(*) AS used FROM club_rewards WHERE customer_id = c.id AND status = 'utilisee') w ON true`;

const rowToCustomer = (r: Row): ClubCustomer => ({
  id: r.id, firstName: r.first_name, phone: r.phone, email: r.email, area: r.area, birthDay: r.birth_day, birthMonth: r.birth_month,
  deliveryAddress: r.delivery_address, channels: CHANNELS.filter((c) => r.channels.includes(c)), createdAt: at(r.created_at),
  net: r.net, visits: r.visits, lastVisitAt: iso(r.last_visit), balance: r.balance, rewardsUsed: r.rewards_used,
});

const REWARD_SELECT = `
  SELECT r.*, c.first_name, c.phone, s.ticket_number, us.ticket_number AS used_ticket,
         d.display_name AS decided_name, p.display_name AS proposed_name, u.display_name AS used_name, x.display_name AS cancelled_name
  FROM club_rewards r JOIN customers c ON c.id = r.customer_id JOIN sales s ON s.id = r.sale_id
  LEFT JOIN sales us ON us.id = r.used_sale_id LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN users p ON p.id = r.proposed_by
  LEFT JOIN users u ON u.id = r.used_by LEFT JOIN users x ON x.id = r.cancelled_by`;

const rowToReward = (r: Row): ClubReward => ({
  id: r.id, customerId: r.customer_id, customerName: r.first_name, customerPhone: r.phone, tierName: r.tier_name, threshold: r.threshold_millimes, days: r.days,
  reachedAt: at(r.reached_at), ticketNumber: r.ticket_number, net: r.net_millimes, status: r.status, kind: r.kind, label: r.label, value: r.value,
  decidedBy: r.decided_name, decidedAt: iso(r.decided_at), proposedBy: r.proposed_name, proposedAt: iso(r.proposed_at),
  usedBy: r.used_name, usedAt: iso(r.used_at), usedTicket: r.used_ticket, cancelledBy: r.cancelled_name, cancelledAt: iso(r.cancelled_at),
  cancelReason: r.cancel_reason, underThreshold: r.under_threshold,
});

const loadCustomer = async (db: Db, id: number) => {
  const { rows: [r] } = await db.query(`${CUSTOMER_SELECT} WHERE c.id = $1 AND c.erased_at IS NULL`, [id]);
  if (!r) throw new ApiError('NOT_FOUND', 'Fiche client introuvable.');
  return rowToCustomer(r);
};
const loadRewards = async (db: Db, where: string, params: unknown[]) =>
  (await db.query(`${REWARD_SELECT} WHERE ${where} ORDER BY r.id DESC LIMIT 500`, params)).rows.map(rowToReward);
const loadReward = async (db: Db, id: number) => (await loadRewards(db, 'r.id = $1', [id]))[0]!;

/** Fiche telle que la caisse l'affiche : client, points utilisables, récompenses. */
async function lookup(db: Db, id: number): Promise<ClubLookup> {
  const customer = await loadCustomer(db, id);
  const { pointsBlock, pointsValue } = await getClubSettings(db);
  return { customer, settings: { pointsBlock, pointsValue }, rewards: await loadRewards(db, `r.customer_id = $1 AND r.status <> 'annulee'`, [id]) };
}

// ---------- Accords ----------
/** Change les canaux acceptés, garde la trace de chaque accord ou retrait et met à jour les envois déjà prévus. */
async function setChannels(c: PoolClient, id: number, before: Channel[], after: Channel[], user: AuthUser, withdrawal: string) {
  if (CHANNELS.every((k) => before.includes(k) === after.includes(k))) return;
  const { shopName } = await getSettings(c);
  await c.query('UPDATE customers SET channels = $1, updated_at = now() WHERE id = $2', [after, id]);
  for (const k of CHANNELS) {
    const granted = after.includes(k);
    if (granted === before.includes(k)) continue;
    await c.query('INSERT INTO customer_consents (customer_id, channel, granted, wording, user_id) VALUES ($1, $2, $3, $4, $5)',
      [id, k, granted, granted ? consentWording(k, shopName) : withdrawal, user.id]);
  }
  const { rows } = await c.query(
    `SELECT m.id, m.channel, m.campaign_id, coalesce(g.channels, $2::text[]) AS wanted FROM club_messages m LEFT JOIN campaigns g ON g.id = m.campaign_id
     WHERE m.customer_id = $1 AND m.status IN ('prevu', 'echec')`, [id, [...CHANNELS]],
  );
  for (const m of rows) {
    if (after.includes(m.channel)) continue;
    const other = pickChannel(m.wanted, after);
    await c.query('UPDATE club_messages SET channel = coalesce($1, channel), status = $2, error = NULL WHERE id = $3', [other, other ? 'prevu' : 'desinscrit', m.id]);
    if (!other && m.campaign_id) await closeIfDone(c, m.campaign_id);
  }
}

// ---------- Messages ----------
/** Campagne sans message restant : terminée. */
const closeIfDone = async (c: PoolClient, id: number) => {
  // Verrou : deux derniers messages envoyés en même temps ne laissent pas la campagne ouverte.
  await c.query('SELECT 1 FROM campaigns WHERE id = $1 FOR UPDATE', [id]);
  await c.query(
    `UPDATE campaigns SET status = 'terminee' WHERE id = $1 AND status = 'validee' AND NOT EXISTS (SELECT 1 FROM club_messages WHERE campaign_id = $1 AND status IN ('prevu', 'envoi', 'echec'))`, [id],
  );
};

const CAMPAIGN_SELECT = `
  SELECT g.*, to_char(g.send_on, 'YYYY-MM-DD') AS send_day, u.display_name AS validated_name,
         (SELECT coalesce(json_object_agg(x.status, x.n), '{}') FROM (SELECT status, count(*)::int AS n FROM club_messages WHERE campaign_id = g.id GROUP BY status) x) AS counts
  FROM campaigns g LEFT JOIN users u ON u.id = g.validated_by`;
const rowToCampaign = (r: Row): Campaign => ({
  id: r.id, name: r.name, occasion: r.occasion, channels: CHANNELS.filter((c) => r.channels.includes(c)), subject: r.subject, body: r.body, sendOn: r.send_day,
  status: r.status, validatedBy: r.validated_name, validatedAt: iso(r.validated_at), counts: { prevu: 0, envoi: 0, envoye: 0, echec: 0, ignore: 0, desinscrit: 0, ...r.counts },
});
const loadCampaign = async (db: Db, id: number) => {
  const { rows: [r] } = await db.query(`${CAMPAIGN_SELECT} WHERE g.id = $1`, [id]);
  if (!r) throw new ApiError('NOT_FOUND', 'Campagne introuvable.');
  return rowToCampaign(r);
};

const texts = async (db: Db) => {
  const shop = await getSettings(db);
  const club = await getClubSettings(db);
  return { club, shop, render: (body: string, firstName: string) => renderMessage(body, { firstName, shopName: shop.shopName, optOut: club.optOutText, phone: shop.phone }) };
};
const addressOf = (r: Row, channel: Channel): string => (channel === 'email' ? r.email : r.phone);

/** Clients qui acceptent au moins un des canaux. Les autres n'apparaissent jamais. */
async function audience(db: Db, channels: Channel[], body: string): Promise<AudienceMember[]> {
  const { render } = await texts(db);
  const { rows } = await db.query('SELECT * FROM customers WHERE erased_at IS NULL AND channels && $1::text[] ORDER BY lower(first_name), id', [channels]);
  return rows.map((r) => {
    const channel = pickChannel(channels, r.channels)!;
    return { customerId: r.id, firstName: r.first_name, phone: r.phone, area: r.area, channel, address: addressOf(r, channel), text: render(body, r.first_name) };
  });
}

async function birthdays(db: Db, days: number): Promise<BirthdayRow[]> {
  const today = todayTunis();
  const { club, render } = await texts(db);
  const { rows } = await db.query('SELECT * FROM customers WHERE erased_at IS NULL AND birth_month IS NOT NULL');
  const near = rows.map((r) => ({ r, b: nextBirthday(r.birth_day, r.birth_month, today) })).filter((x) => x.b.inDays <= days);
  const { rows: sent } = await db.query(
    'SELECT id, customer_id, birthday_year, status, error FROM club_messages WHERE birthday_year IS NOT NULL AND customer_id = ANY($1::int[])', [near.map((x) => x.r.id)],
  );
  return near.map(({ r, b }) => ({ r, b, m: sent.find((x) => x.customer_id === r.id && x.birthday_year === b.year) })).map(({ r, b, m }) => ({
    customerId: r.id, firstName: r.first_name, phone: r.phone, date: b.date, inDays: b.inDays, channel: pickChannel(CHANNELS, r.channels),
    text: render(club.birthdayMessage, r.first_name),
    messageId: m?.id ?? null, status: m?.status ?? null, error: m?.error ?? null,
  })).sort((a, b) => a.inDays - b.inDays || a.firstName.localeCompare(b.firstName, 'fr'));
}

/** Au-delà, un envoi sans réponse n'arrivera plus à son terme : le responsable décide. */
const SENDING_MS = 60_000;
const birthdayDue = (b: BirthdayRow) => !!b.channel && (b.status === null || ['prevu', 'envoi', 'echec'].includes(b.status));

/** Contrôles faits à chaque envoi : campagne validée, date atteinte, accord toujours donné. again : le responsable a vérifié un envoi incertain. */
async function outgoing(c: PoolClient, id: number, again = true): Promise<{ campaignId: number | null; wanted: Channel[]; row: Row; message: OutgoingMessage }> {
  const { rows: [m] } = await c.query(
    `SELECT m.*, c.first_name, c.phone, c.email, c.channels, c.erased_at, g.status AS campaign_status, g.subject, g.channels AS campaign_channels, g.body AS campaign_body, to_char(g.send_on, 'YYYY-MM-DD') AS send_day
     FROM club_messages m JOIN customers c ON c.id = m.customer_id LEFT JOIN campaigns g ON g.id = m.campaign_id WHERE m.id = $1 FOR NO KEY UPDATE OF m, c`, [id],
  );
  if (!m) throw new ApiError('NOT_FOUND', 'Message introuvable.');
  if (m.status === 'desinscrit' || m.erased_at || !m.channels.includes(m.channel)) {
    throw new ApiError('CONFLICT', `${m.first_name} s’est désinscrit : aucun message ne peut lui être envoyé.`);
  }
  if (m.status === 'envoye' || m.status === 'ignore') throw new ApiError('CONFLICT', m.status === 'envoye' ? 'Ce message a déjà été envoyé.' : 'Ce message a été écarté.');
  if (m.status === 'envoi' && !m.error && Date.now() - m.sent_at.getTime() < SENDING_MS) throw new ApiError('CONFLICT', 'Ce message est en cours d’envoi.');
  if (m.status === 'envoi' && !again) throw new ApiError('CONFLICT', `Vérifiez d’abord si ${m.first_name} a reçu ce message.`);
  if (m.campaign_id && m.campaign_status !== 'validee') throw new ApiError('CONFLICT', 'Cette campagne n’est pas validée.');
  if (m.campaign_id && m.send_day > todayTunis()) throw new ApiError('CONFLICT', 'Cette campagne est programmée pour plus tard.');
  const { club, render } = await texts(c);
  return {
    campaignId: m.campaign_id,
    wanted: m.campaign_channels ?? [...CHANNELS],
    row: m,
    message: {
      id: m.id, channel: m.channel, address: addressOf(m, m.channel), subject: m.channel === 'email' ? m.subject ?? 'Joyeux anniversaire !' : null,
      text: render(m.campaign_body ?? club.birthdayMessage, m.first_name),
    },
  };
}

/**
 * Envoie un message sans ouvrir d'application. Il est réservé en base avant l'appel au service d'envoi : deux clics, deux postes
 * ou une coupure ne peuvent pas l'envoyer deux fois.
 */
async function sendMessage(pool: Pool, cfg: MessagingConfig, id: number, userId: number, again: boolean): Promise<SendOutcome> {
  const ready = readyChannels(cfg);
  const claim = await withTransaction(pool, async (c) => {
    const { row, wanted, message, campaignId } = await outgoing(c, id, again);
    const { shop } = await texts(c);
    // Canal pas encore activé : un autre canal accepté par le client est utilisé.
    const channel = ready[message.channel] ? message.channel : pickChannel(wanted.filter((k) => ready[k]), row.channels);
    if (!channel) return { manual: message };
    const m: OutgoingMessage = { ...message, channel, address: addressOf(row, channel), subject: channel === 'email' ? row.subject ?? 'Joyeux anniversaire !' : null };
    await c.query(`UPDATE club_messages SET status = 'envoi', channel = $1, body = $2, sent_at = now(), user_id = $3, error = NULL WHERE id = $4`, [channel, m.text, userId, id]);
    return { m, campaignId, shopName: shop.shopName };
  });
  if ('manual' in claim) return { status: 'manual', message: claim.manual! };
  const { m, campaignId, shopName } = claim;
  const r = await deliver(cfg, shopName, m, 'marketing'); // offres et vœux du Club
  await withTransaction(pool, async (c) => {
    if (campaignId) await c.query('SELECT 1 FROM campaigns WHERE id = $1 FOR UPDATE', [campaignId]);
    // Parti : noté dans tous les cas. Sinon, une décision prise entre-temps (annulation, désinscription) est respectée.
    if (r.ok) await c.query(`UPDATE club_messages SET status = 'envoye', sent_at = now() WHERE id = $1`, [id]);
    else if (r.unknown) await c.query(`UPDATE club_messages SET error = $1 WHERE id = $2 AND status = 'envoi'`, [r.error, id]);
    else await c.query(`UPDATE club_messages SET status = 'echec', error = $1, sent_at = NULL, body = NULL WHERE id = $2 AND status = 'envoi'`, [r.error.slice(0, 300), id]);
    if (campaignId) await closeIfDone(c, campaignId);
  });
  return r.ok ? { status: 'envoye', channel: m.channel } : { status: r.unknown ? 'envoi' : 'echec', channel: m.channel, error: r.error, stop: !!r.stop };
}

/** Club Jar'Monie. À la caisse : une fiche à la fois, par numéro exact. Listes, récompenses et messages : responsable uniquement. */
export function registerClub(app: FastifyInstance, pool: Pool, auth: (req: FastifyRequest) => Promise<void>, noRateLimit: boolean, messaging: () => MessagingConfig) {
  const manager = async (req: FastifyRequest) => {
    await auth(req);
    requirePermission(req.user, 'club.manage');
  };
  const seller = async (req: FastifyRequest) => {
    await auth(req);
    requirePermission(req.user, 'sale.create');
  };
  const phoneConflict = (e: unknown) => (isUniqueViolation(e, 'customers_phone_key') ? new ApiError('CONFLICT', 'Ce numéro a déjà une fiche au Club.') : e);

  // ---------- À la caisse ----------
  // POST : un numéro de téléphone n'a pas sa place dans l'adresse, inscrite au journal du serveur. Limité : pas de recherche en série.
  app.post('/club/lookup', { onRequest: seller, config: noRateLimit ? {} : { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { phone } = z.object({ phone: phoneField }).parse(req.body);
    const { rows: [r] } = await pool.query('SELECT id FROM customers WHERE phone = $1', [phone]);
    return { phone, found: r ? await lookup(pool, r.id) : null };
  });

  app.post('/club/customers', { onRequest: seller }, async (req, reply) => {
    const b: ClubCustomerInput = customerBody.parse(req.body);
    try {
      const found = await withTransaction(pool, async (c) => {
        const { rows: [{ id }] } = await c.query(
          `INSERT INTO customers (phone, first_name, email, area, birth_day, birth_month, delivery_address, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [b.phone, b.firstName, b.email, b.area, b.birthDay, b.birthMonth, b.deliveryAddress, req.user.id],
        );
        await setChannels(c, id, [], b.channels, req.user, '');
        return lookup(c, id);
      });
      return reply.status(201).send({ found });
    } catch (e) {
      throw phoneConflict(e);
    }
  });

  app.put('/club/customers/:id', { onRequest: seller }, async (req) => {
    const { id } = idParam.parse(req.params);
    const b: ClubCustomerInput = customerBody.parse(req.body);
    try {
      return await withTransaction(pool, async (c) => {
        const cur = await lockCustomer(c, id);
        // Un caissier doit connaître le numéro : il ne peut pas parcourir les fiches une par une.
        if (cur.phone !== b.phone && !can(req.user, 'club.manage')) throw new ApiError('FORBIDDEN', 'Seul le responsable peut changer le numéro d’une fiche.');
        // L'accord par email est retiré avant l'adresse, et ajouté après elle.
        const kept = cur.channels.filter((k: Channel) => b.channels.includes(k));
        await setChannels(c, id, cur.channels, kept, req.user, 'Retiré à la demande du client');
        await c.query(
          `UPDATE customers SET phone = $1, first_name = $2, email = $3, area = $4, birth_day = $5, birth_month = $6, delivery_address = $7, updated_at = now() WHERE id = $8`,
          [b.phone, b.firstName, b.email, b.area, b.birthDay, b.birthMonth, b.deliveryAddress, id],
        );
        await setChannels(c, id, kept, b.channels, req.user, '');
        return { found: await lookup(c, id) };
      });
    } catch (e) {
      throw phoneConflict(e);
    }
  });

  /** Désinscription de tous les messages, d'après le numéro (réponse STOP, demande en boutique). Points et cadeaux conservés. */
  app.post('/club/unsubscribe', { onRequest: seller }, async (req) => {
    const { phone } = z.object({ phone: phoneField }).parse(req.body);
    return withTransaction(pool, async (c) => {
      const { rows: [r] } = await c.query('SELECT * FROM customers WHERE phone = $1 FOR NO KEY UPDATE', [phone]);
      if (!r) throw new ApiError('NOT_FOUND', 'Aucune fiche avec ce numéro.');
      await setChannels(c, r.id, r.channels, [], req.user, 'Désinscription de tous les messages');
      return { changed: r.channels.length > 0, found: await lookup(c, r.id) };
    });
  });

  /** La caisse indique que la récompense a été proposée, ou que le cadeau a été remis. */
  app.post('/club/rewards/:id/:action', { onRequest: seller }, async (req) => {
    const { id, action } = z.object({ id: z.coerce.number().int().positive(), action: z.enum(['propose', 'use']) }).parse(req.params);
    return withTransaction(pool, async (c) => {
      // Client verrouillé avant sa récompense, comme à l'encaissement : points exacts même avec plusieurs caisses.
      const { rows: [owner] } = await c.query('SELECT customer_id FROM club_rewards WHERE id = $1', [id]);
      if (owner) await lockCustomer(c, owner.customer_id, true);
      const { rows: [r] } = await c.query('SELECT status, kind, customer_id, threshold_millimes, label FROM club_rewards WHERE id = $1 FOR UPDATE', [id]);
      if (!r) throw new ApiError('NOT_FOUND', 'Récompense introuvable.');
      if (r.status === 'signalee') throw new ApiError('CONFLICT', 'Le responsable doit d’abord choisir et valider l’avantage.');
      if (r.status === 'utilisee') throw new ApiError('CONFLICT', 'Cette récompense a déjà été utilisée.');
      if (r.status === 'annulee') throw new ApiError('CONFLICT', 'Cette récompense a été annulée.');
      let taken = 0;
      if (action === 'use') {
        if (r.kind !== 'cadeau') throw new ApiError('VALIDATION', 'Cette remise s’utilise à l’encaissement.');
        await c.query(`UPDATE club_rewards SET status = 'utilisee', used_by = $1, used_at = now() WHERE id = $2`, [req.user.id, id]);
        taken = await chargeReward(c, { customerId: r.customer_id, userId: req.user.id, threshold: r.threshold_millimes, label: r.label });
      } else if (r.status === 'validee') {
        await c.query(`UPDATE club_rewards SET status = 'proposee', proposed_by = $1, proposed_at = now() WHERE id = $2`, [req.user.id, id]);
      }
      return { reward: await loadReward(c, id), pointsTaken: pointsOf(taken) };
    });
  });

  // ---------- Responsable : clients ----------
  /** Tout ce qui attend le responsable : compteurs du menu et lignes de la cloche. */
  app.get('/club/summary', { onRequest: manager }, async (): Promise<ClubSummary> => {
    const { rows: gifts } = await pool.query(
      `SELECT r.id, r.days, r.net_millimes, c.first_name FROM club_rewards r JOIN customers c ON c.id = r.customer_id WHERE r.status = 'signalee' ORDER BY r.id DESC`,
    );
    const { rows: campaigns } = await pool.query(
      `SELECT g.id, g.name, count(m.id) FILTER (WHERE m.status = 'prevu')::int AS waiting, count(m.id) FILTER (WHERE m.status IN ('echec', 'envoi'))::int AS failed
       FROM campaigns g LEFT JOIN club_messages m ON m.campaign_id = g.id WHERE g.status = 'validee' AND g.send_on <= $1::date GROUP BY g.id ORDER BY g.send_on, g.id`, [todayTunis()],
    );
    const days = (await birthdays(pool, 0)).filter(birthdayDue);
    const people = (n: number) => `${n} client${n > 1 ? 's' : ''}`;
    const todo: ClubTodo[] = [
      ...gifts.map((r): ClubTodo => ({ key: `r${r.id}`, kind: 'cadeau', title: `${r.first_name} a gagné un cadeau`, detail: `Choisissez-le · ${formatDT(r.net_millimes)} d’achats en ${r.days} jours` })),
      ...days.map((b): ClubTodo => (b.status === 'echec' || b.status === 'envoi'
        ? { key: `e${b.customerId}`, kind: 'echec', title: `Anniversaire de ${b.firstName} : message pas envoyé`, detail: b.error ?? 'Envoi à vérifier' }
        : { key: `b${b.customerId}`, kind: 'anniversaire', title: `Anniversaire de ${b.firstName}`, detail: `${b.inDays === 0 ? 'Aujourd’hui' : 'Il y a quelques jours'} · envoyez-lui un message` })),
      ...campaigns.map((g): ClubTodo => (g.waiting
        ? { key: `c${g.id}`, kind: 'message', title: `Message à envoyer : ${g.name}`, detail: `${people(g.waiting + g.failed)} à contacter` }
        : { key: `f${g.id}`, kind: 'echec', title: `Message pas envoyé : ${g.name}`, detail: `${people(g.failed)} à reprendre` })),
    ];
    return { rewardsToValidate: gifts.length, campaignsDue: campaigns.length, birthdaysToday: days.length, todo: todo.slice(0, 50) };
  });

  app.post('/club/search', { onRequest: manager }, async (req) => {
    const q = z.object({
      q: z.string().trim().max(60).default(''),
      sort: z.enum(['visite', 'achats', 'prenom']).default('visite'),
      only: z.enum(['tous', 'joignables', 'sans_accord']).default('tous'),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
    }).parse(req.body ?? {});
    const params: unknown[] = [];
    const where = ['c.erased_at IS NULL'];
    if (q.only !== 'tous') where.push(`cardinality(c.channels) ${q.only === 'joignables' ? '>' : '='} 0`);
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      const parts = [`c.first_name ILIKE $1`, `c.area ILIKE $1`, `c.email ILIKE $1`];
      const digits = q.q.replace(/\D/g, '');
      if (digits.length >= 2) {
        params.push(`%${digits}%`);
        parts.push('c.phone LIKE $2');
      }
      where.push(`(${parts.join(' OR ')})`);
    }
    const filter = `WHERE ${where.join(' AND ')}`;
    const order = { visite: 'v.last_visit DESC NULLS LAST, c.id DESC', achats: 'coalesce(v.net, 0) DESC, c.id DESC', prenom: 'lower(c.first_name), c.id' }[q.sort];
    const [{ rows }, { rows: [n] }] = await Promise.all([
      pool.query(`${CUSTOMER_SELECT} ${filter} ORDER BY ${order} LIMIT ${q.limit} OFFSET ${q.offset}`, params),
      pool.query(
        `SELECT count(*)::int AS total, (SELECT count(*) FROM customers WHERE erased_at IS NULL)::int AS members,
                (SELECT count(*) FROM customers WHERE erased_at IS NULL AND cardinality(channels) > 0)::int AS reachable,
                (SELECT coalesce(sum(total_millimes - refunded_millimes), 0) FROM sales WHERE customer_id IS NOT NULL)::bigint AS net
         FROM customers c ${filter}`, params,
      ),
    ]);
    return { customers: rows.map(rowToCustomer), total: n.total, members: n.members, reachable: n.reachable, net: n.net };
  });

  const detail = async (db: Db, id: number): Promise<ClubCustomerDetail> => {
    const customer = await loadCustomer(db, id);
    const sales = await db.query('SELECT id, ticket_number, created_at, total_millimes, refunded_millimes FROM sales WHERE customer_id = $1 ORDER BY id DESC LIMIT 100', [id]);
    const points = await db.query(
      `SELECT p.*, s.ticket_number, u.display_name FROM club_points p LEFT JOIN sales s ON s.id = p.sale_id LEFT JOIN users u ON u.id = p.user_id
       WHERE p.customer_id = $1 ORDER BY p.id DESC LIMIT 100`, [id],
    );
    const consents = await db.query(
      'SELECT k.*, u.display_name FROM customer_consents k LEFT JOIN users u ON u.id = k.user_id WHERE k.customer_id = $1 ORDER BY k.id DESC', [id],
    );
    return {
      customer,
      rewards: await loadRewards(db, 'r.customer_id = $1', [id]),
      sales: sales.rows.map((s) => ({ id: s.id, ticketNumber: s.ticket_number, createdAt: at(s.created_at), total: s.total_millimes, refunded: s.refunded_millimes })),
      points: points.rows.map((p) => ({ id: p.id, kind: p.kind, delta: p.delta_millimes, ticketNumber: p.ticket_number, userName: p.display_name, note: p.note, createdAt: at(p.created_at) })),
      consents: consents.rows.map((k) => ({ id: k.id, channel: k.channel, granted: k.granted, wording: k.wording, userName: k.display_name, createdAt: at(k.created_at) })),
    };
  };
  app.get('/club/customers/:id', { onRequest: manager }, async (req) => detail(pool, idParam.parse(req.params).id));

  app.post('/club/customers/:id/points', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = z.object({
      points: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0, 'indiquez un nombre de points'),
      note: z.string().trim().min(1, 'obligatoire').max(200),
    }).parse(req.body);
    return withTransaction(pool, async (c) => {
      await lockCustomer(c, id);
      const balance = await balanceOf(c, id);
      if (b.points < 0 && balance + b.points * 1000 < 0) {
        throw new ApiError('VALIDATION', `Ce client a ${Math.max(0, pointsOf(balance))} points : impossible d’en retirer ${-b.points}.`);
      }
      await c.query(`INSERT INTO club_points (customer_id, kind, delta_millimes, user_id, note) VALUES ($1, 'ajustement', $2, $3, $4)`, [id, b.points * 1000, req.user.id, b.note]);
      return detail(c, id);
    });
  });

  /** Efface les données personnelles. Ventes et montants restent, sans lien avec une personne identifiable. */
  app.delete('/club/customers/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTransaction(pool, async (c) => {
      const cur = await lockCustomer(c, id);
      await setChannels(c, id, cur.channels, [], req.user, 'Fiche effacée');
      await c.query('UPDATE club_messages SET body = NULL, error = NULL WHERE customer_id = $1', [id]);
      await c.query(
        `UPDATE club_rewards SET status = 'annulee', cancelled_by = $1, cancelled_at = now(), cancel_reason = 'Fiche effacée'
         WHERE customer_id = $2 AND status IN ('signalee', 'validee', 'proposee')`, [req.user.id, id],
      );
      await c.query(
        `UPDATE customers SET phone = NULL, first_name = 'Client effacé', email = NULL, area = NULL, birth_day = NULL, birth_month = NULL, delivery_address = NULL,
           erased_at = now(), updated_at = now() WHERE id = $1`, [id],
      );
      return { ok: true };
    });
  });

  // ---------- Responsable : réglages et paliers ----------
  app.get('/club/settings', { onRequest: manager }, async () => ({ settings: await getClubSettings(pool) }));
  app.put('/club/settings', { onRequest: manager }, async (req) => {
    const s: ClubSettings = settingsBody.parse(req.body);
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('club', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(s)],
    );
    return { settings: s };
  });

  // ---------- Responsable : envoi automatique ----------
  app.get('/club/messaging', { onRequest: manager }, async (): Promise<MessagingStatus> => ({ ready: readyChannels(messaging()) }));
  /** Message d'essai, vers le téléphone ou l'email du responsable. */
  app.post('/club/messaging/test', { onRequest: manager }, async (req) => {
    const b = z.object({ channel: z.enum(CHANNELS), to: z.string().trim().min(1, 'obligatoire').max(120) }).parse(req.body);
    const to = b.channel === 'email' ? (z.email().safeParse(b.to).success ? b.to : null) : normalizePhone(b.to);
    if (!to) throw new ApiError('VALIDATION', b.channel === 'email' ? 'Adresse email invalide.' : 'Numéro invalide : 8 chiffres, ou +indicatif pour l’étranger.');
    if (b.channel === 'sms' && !to.startsWith('+216')) throw new ApiError('VALIDATION', 'SMS réservé aux numéros tunisiens (+216 et 8 chiffres).');
    const cfg = messaging();
    if (!readyChannels(cfg)[b.channel]) throw new ApiError('CONFLICT', 'Ce canal n’est pas encore relié sur le serveur.');
    const { shopName } = await getSettings(pool);
    const r = await deliver(cfg, shopName, { channel: b.channel, address: to, subject: `Essai ${shopName}`, text: `Bonjour, ceci est un essai de ${shopName}. Vos messages partent bien !` }, 'transactional');
    if (!r.ok) throw new ApiError('CONFLICT', r.error);
    return { ok: true };
  });

  const loadTiers = async (): Promise<ClubTier[]> => (await pool.query(
    'SELECT t.*, (SELECT count(*) FROM club_rewards r WHERE r.tier_id = t.id)::int AS n FROM club_tiers t ORDER BY t.active DESC, t.threshold_millimes, t.id',
  )).rows.map((t) => ({ id: t.id, name: t.name, threshold: t.threshold_millimes, days: t.days, repeatable: t.repeatable, active: t.active, rewardsCount: t.n }));

  app.get('/club/tiers', { onRequest: manager }, async () => ({ tiers: await loadTiers() }));
  app.post('/club/tiers', { onRequest: manager }, async (req, reply) => {
    const b = tierBody.parse(req.body);
    await pool.query('INSERT INTO club_tiers (name, threshold_millimes, days, repeatable, active) VALUES ($1,$2,$3,$4,$5)', [b.name, b.threshold, b.days, b.repeatable, b.active]);
    return reply.status(201).send({ tiers: await loadTiers() });
  });
  app.put('/club/tiers/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = tierBody.parse(req.body);
    const { rowCount } = await pool.query(
      'UPDATE club_tiers SET name = $1, threshold_millimes = $2, days = $3, repeatable = $4, active = $5 WHERE id = $6', [b.name, b.threshold, b.days, b.repeatable, b.active, id],
    );
    if (!rowCount) throw new ApiError('NOT_FOUND', 'Palier introuvable.');
    return { tiers: await loadTiers() };
  });
  app.delete('/club/tiers/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    try {
      await pool.query('DELETE FROM club_tiers WHERE id = $1', [id]);
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw new ApiError('CONFLICT', 'Des clients ont déjà atteint ce palier : désactivez-le au lieu de le supprimer.');
      throw e;
    }
    return { tiers: await loadTiers() };
  });

  /** Première page : une seule demande, lectures en parallèle (la base en ligne est loin). */
  app.get('/club/home', { onRequest: manager }, async (): Promise<ClubHome> => {
    const [rewards, campaigns, near, settings, tiers] = await Promise.all([
      loadRewards(pool, `r.status = 'signalee'`, []),
      pool.query(`${CAMPAIGN_SELECT} WHERE g.status = 'validee' AND g.send_on <= $1::date ORDER BY g.send_on, g.id`, [todayTunis()]),
      birthdays(pool, 0), getClubSettings(pool), loadTiers(),
    ]);
    return {
      rewards, campaigns: campaigns.rows.map(rowToCampaign), birthdays: near.filter(birthdayDue), settings,
      tiers: tiers.filter((t) => t.active),
    };
  });

  // ---------- Responsable : récompenses ----------
  app.get('/club/rewards', { onRequest: manager }, async () => ({ rewards: await loadRewards(pool, 'true', []) }));

  /** Le responsable choisit et valide l'avantage (modifiable tant qu'il n'est pas utilisé). */
  app.put('/club/rewards/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const label = z.string().trim().min(1, 'décrivez l’avantage').max(80);
    const b = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('cadeau'), label }),
      z.object({ kind: z.literal('montant'), label, value: millimes }),
      z.object({ kind: z.literal('pourcentage'), label, value: z.number().int().min(1).max(100) }),
    ]).parse(req.body);
    return withTransaction(pool, async (c) => {
      const { rows: [r] } = await c.query('SELECT status FROM club_rewards WHERE id = $1 FOR UPDATE', [id]);
      if (!r) throw new ApiError('NOT_FOUND', 'Récompense introuvable.');
      if (r.status === 'utilisee' || r.status === 'annulee') throw new ApiError('CONFLICT', `Cette récompense est déjà ${r.status === 'utilisee' ? 'utilisée' : 'annulée'}.`);
      await c.query(
        `UPDATE club_rewards SET status = 'validee', kind = $1, label = $2, value = $3, decided_by = $4, decided_at = now(), proposed_by = NULL, proposed_at = NULL WHERE id = $5`,
        [b.kind, b.label, b.kind === 'cadeau' ? null : b.value, req.user.id, id],
      );
      return { reward: await loadReward(c, id) };
    });
  });

  app.post('/club/rewards/:id/cancel', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: optional(200) }).parse(req.body);
    return withTransaction(pool, async (c) => {
      const { rows: [r] } = await c.query('SELECT status FROM club_rewards WHERE id = $1 FOR UPDATE', [id]);
      if (!r) throw new ApiError('NOT_FOUND', 'Récompense introuvable.');
      if (r.status === 'utilisee') throw new ApiError('CONFLICT', 'Cette récompense a déjà été utilisée.');
      if (r.status !== 'annulee') {
        await c.query(`UPDATE club_rewards SET status = 'annulee', cancelled_by = $1, cancelled_at = now(), cancel_reason = $2 WHERE id = $3`, [req.user.id, reason, id]);
      }
      return { reward: await loadReward(c, id) };
    });
  });

  // ---------- Responsable : campagnes ----------
  app.get('/club/campaigns', { onRequest: manager }, async () => ({
    campaigns: (await pool.query(`${CAMPAIGN_SELECT} ORDER BY (g.status IN ('brouillon', 'validee')) DESC, g.send_on DESC, g.id DESC LIMIT 200`)).rows.map(rowToCampaign),
  }));

  const readCampaign = (body: unknown) => {
    const b = campaignBody.parse(body);
    if (b.sendOn < todayTunis()) throw new ApiError('VALIDATION', 'Choisissez une date à partir d’aujourd’hui.');
    return b;
  };
  const lockCampaign = async (c: PoolClient, id: number) => {
    const { rows: [r] } = await c.query(`SELECT *, to_char(send_on, 'YYYY-MM-DD') AS send_day FROM campaigns WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new ApiError('NOT_FOUND', 'Campagne introuvable.');
    return r;
  };

  app.post('/club/campaigns', { onRequest: manager }, async (req, reply) => {
    const b = readCampaign(req.body);
    const { rows: [r] } = await pool.query(
      'INSERT INTO campaigns (name, occasion, channels, subject, body, send_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [b.name, b.occasion, b.channels, b.subject, b.body, b.sendOn, req.user.id],
    );
    return reply.status(201).send({ campaign: await loadCampaign(pool, r.id) });
  });

  /** Tout changement annule la validation : le responsable revoit le message et les destinataires. */
  app.put('/club/campaigns/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const b = readCampaign(req.body);
    return withTransaction(pool, async (c) => {
      const g = await lockCampaign(c, id);
      if (!['brouillon', 'validee'].includes(g.status)) throw new ApiError('CONFLICT', 'Cette campagne est terminée ou annulée.');
      if ((await c.query(`SELECT 1 FROM club_messages WHERE campaign_id = $1 AND status IN ('envoye', 'envoi') LIMIT 1`, [id])).rows.length) {
        throw new ApiError('CONFLICT', 'Des messages sont déjà partis : cette campagne ne peut plus être modifiée.');
      }
      await c.query('DELETE FROM club_messages WHERE campaign_id = $1', [id]);
      await c.query(
        `UPDATE campaigns SET name = $1, occasion = $2, channels = $3, subject = $4, body = $5, send_on = $6, status = 'brouillon', validated_by = NULL, validated_at = NULL WHERE id = $7`,
        [b.name, b.occasion, b.channels, b.subject, b.body, b.sendOn, id],
      );
      return { campaign: await loadCampaign(c, id) };
    });
  });

  app.get('/club/campaigns/:id/audience', { onRequest: manager }, async (req) => {
    const campaign = await loadCampaign(pool, idParam.parse(req.params).id);
    return { campaign, audience: await audience(pool, campaign.channels, campaign.body) };
  });

  app.post('/club/campaigns/:id/validate', { onRequest: manager, bodyLimit: 1024 * 1024 }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { customerIds } = z.object({ customerIds: z.array(z.number().int().positive()).min(1, 'choisissez au moins un client').max(50_000) }).parse(req.body);
    return withTransaction(pool, async (c) => {
      const g = await lockCampaign(c, id);
      if (g.status !== 'brouillon') throw new ApiError('CONFLICT', 'Cette campagne n’est plus un brouillon.');
      if (g.send_day < todayTunis()) throw new ApiError('VALIDATION', 'La date d’envoi est passée : choisissez-en une nouvelle.');
      const wanted = new Set(customerIds);
      // Relu au moment de valider : un client désinscrit entre-temps n'est pas retenu.
      const people = (await audience(c, g.channels, g.body)).filter((p) => wanted.has(p.customerId));
      if (!people.length) throw new ApiError('VALIDATION', 'Aucun de ces clients n’accepte plus de recevoir ce message.');
      await c.query(
        'INSERT INTO club_messages (campaign_id, customer_id, channel) SELECT $1, x.id, x.channel FROM unnest($2::int[], $3::text[]) AS x(id, channel)',
        [id, people.map((p) => p.customerId), people.map((p) => p.channel)],
      );
      await c.query(`UPDATE campaigns SET status = 'validee', validated_by = $1, validated_at = now() WHERE id = $2`, [req.user.id, id]);
      return { campaign: await loadCampaign(c, id) };
    });
  });

  app.post('/club/campaigns/:id/cancel', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTransaction(pool, async (c) => {
      const g = await lockCampaign(c, id);
      if (!['brouillon', 'validee'].includes(g.status)) throw new ApiError('CONFLICT', 'Cette campagne est déjà terminée ou annulée.');
      await c.query(`UPDATE club_messages SET status = 'ignore' WHERE campaign_id = $1 AND status IN ('prevu', 'envoi', 'echec')`, [id]);
      await c.query(`UPDATE campaigns SET status = 'annulee' WHERE id = $1`, [id]);
      return { campaign: await loadCampaign(c, id) };
    });
  });

  app.delete('/club/campaigns/:id', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTransaction(pool, async (c) => {
      if ((await lockCampaign(c, id)).status !== 'brouillon') throw new ApiError('CONFLICT', 'Seul un brouillon peut être supprimé : annulez la campagne.');
      await c.query('DELETE FROM campaigns WHERE id = $1', [id]);
      return { ok: true };
    });
  });

  app.get('/club/campaigns/:id/messages', { onRequest: manager }, async (req) => {
    const campaign = await loadCampaign(pool, idParam.parse(req.params).id);
    const { render } = await texts(pool);
    const { rows } = await pool.query(
      `SELECT m.*, c.first_name, c.phone, u.display_name FROM club_messages m JOIN customers c ON c.id = m.customer_id LEFT JOIN users u ON u.id = m.user_id
       WHERE m.campaign_id = $1 ORDER BY lower(c.first_name), m.id`, [campaign.id],
    );
    const messages: CampaignMessage[] = rows.map((m) => ({
      id: m.id, customerId: m.customer_id, firstName: m.first_name, phone: m.phone, channel: m.channel, status: m.status, error: m.error,
      text: m.body ?? render(campaign.body, m.first_name), sentAt: iso(m.sent_at), sentBy: m.display_name,
    }));
    return { campaign, messages };
  });

  // ---------- Responsable : envoi ----------
  const againBody = z.object({ again: z.boolean().default(false) });
  /** Un clic : le message part par le canal du client. L'application enchaîne les clients d'une campagne. */
  app.post('/club/messages/:id/send', { onRequest: manager }, async (req): Promise<{ result: SendOutcome }> => {
    const { id } = idParam.parse(req.params);
    const { again } = againBody.parse(req.body ?? {});
    return { result: await sendMessage(pool, messaging(), id, req.user.id, again) };
  });

  /** Envoi assisté, quand le canal n'est pas activé : le message s'ouvre dans l'application du responsable, qui confirme ensuite. */
  app.post('/club/messages/:id/open', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTransaction(pool, async (c) => ({ message: (await outgoing(c, id)).message }));
  });

  app.post('/club/messages/:id/mark', { onRequest: manager }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { status } = z.object({ status: z.enum(['envoye', 'ignore']) }).parse(req.body);
    return withTransaction(pool, async (c) => {
      const { campaignId, message } = await outgoing(c, id);
      const sent = status === 'envoye';
      await c.query('UPDATE club_messages SET status = $1, body = $2, sent_at = $3, user_id = $4, error = NULL WHERE id = $5', [status, sent ? message.text : null, sent ? new Date() : null, req.user.id, id]);
      if (campaignId) await closeIfDone(c, campaignId);
      return { ok: true };
    });
  });

  app.get('/club/birthdays', { onRequest: manager }, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(0).max(366).default(30) }).parse(req.query);
    return { birthdays: await birthdays(pool, days) };
  });

  /** Message d'anniversaire du jour : un seul par client et par an. */
  const prepareBirthday = async (c: PoolClient, id: number): Promise<number> => {
    const r = await lockCustomer(c, id);
    if (!r.birth_month) throw new ApiError('VALIDATION', 'Anniversaire non renseigné.');
    const b = nextBirthday(r.birth_day, r.birth_month, todayTunis());
    if (b.inDays > 0) throw new ApiError('CONFLICT', 'Ce message pourra partir le jour de l’anniversaire.');
    const channel = pickChannel(CHANNELS, r.channels);
    if (!channel) throw new ApiError('CONFLICT', `${r.first_name} n’accepte pas de recevoir de messages.`);
    // Déjà préparé : même message. Désinscrit puis de nouveau d'accord : il redevient possible.
    const { rows: [m] } = await c.query(
      `INSERT INTO club_messages AS m (customer_id, birthday_year, channel) VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, birthday_year) DO UPDATE SET
         channel = CASE WHEN m.status IN ('prevu', 'echec', 'desinscrit') THEN EXCLUDED.channel ELSE m.channel END,
         status = CASE WHEN m.status = 'desinscrit' THEN 'prevu' ELSE m.status END
       RETURNING id`, [id, b.year, channel],
    );
    return m.id;
  };
  app.post('/club/birthdays/:id/send', { onRequest: manager }, async (req): Promise<{ result: SendOutcome }> => {
    const { id } = idParam.parse(req.params);
    const { again } = againBody.parse(req.body ?? {});
    const messageId = await withTransaction(pool, (c) => prepareBirthday(c, id));
    return { result: await sendMessage(pool, messaging(), messageId, req.user.id, again) };
  });
}
