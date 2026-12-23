import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { z, ZodError } from 'zod';
import { CATEGORY_COLORS, can, cleanFamily, formatQty, GRANTS, type LoginStart, type User, normalizeGrants, sameMeasure, suggestedThreshold, type CheckoutRequest, type Permission, type ShopSettings } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { isUniqueViolation, withTransaction } from './db.js';
import { ApiError } from './errors.js';
import {
  authenticate, endUserSessions, hashPassword, openSession, requirePermission, rowToAuthSession, rowToUser, secretKey,
  signToken, verifyPassword, rowToUserSummary, type AuthUser,
} from './auth.js';
import { hideCosts, PRODUCT_SELECT, rowToCategory, rowToMovement, rowToProduct } from './mappers.js';
import { checkout, checkoutSchema, loadSale } from './sales.js';
import { getSettings, saveSettings, settingsSchema } from './settings.js';
import { cashReport, listCashSessions, loadCashSession } from './cash.js';
import { registerHr } from './hr.js';
import { registerPayroll } from './payroll.js';
import { registerClub } from './club.js';
import { messagingFromEnv, type MessagingConfig } from './messaging.js';
import { createReturn, returnSchema } from './returns.js';
import { drawForItems, fillQuantities, setLinks } from './links.js';
import { daysBetween, revenueReport } from './reports.js';
import { attachPhoto, cleanupPhotos, PHOTO_MAX_BYTES, PHOTO_TYPES, queueCurrentPhoto, receivePhoto, removePhoto, type PhotoStorage } from './photos.js';

export interface AppOptions {
  pool: Pool;
  jwtSecret: string;
  logger?: boolean | object;
  /** Désactive la limitation de débit (tests). */
  disableRateLimit?: boolean;
  /** Stockage des photos produits (UploadThing). null : photos désactivées. */
  photoStorage?: PhotoStorage | null;
  /** Comptes d'envoi des messages du Club. Absent (tests, application locale) : tout s'envoie à la main. */
  messaging?: () => MessagingConfig;
  /** Compresse les réponses (serveur en ligne : moins de données transférées). */
  compress?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser;
  }
}

const idParam = z.object({ id: z.coerce.number().int().positive() });

/** Champs photo communs aux fiches produit et catégorie. */
const photoFields = {
  /** Photo envoyée via POST /photos, associée à l'enregistrement. */
  photoUploadId: z.uuid().nullish(),
  /** Retire la photo actuelle (supprimée du stockage après l'enregistrement). */
  removePhoto: z.boolean().default(false),
};

/** Stock maximal : 1 000 tonnes en grammes, sous la limite d'un entier PostgreSQL. */
const MAX_QTY = 1_000_000_000;
/** Absent : inchangé. null : à la pièce. */
const unitField = z.string().trim().min(1).max(12).regex(/^\p{L}[\p{L}\d .²³-]*$/u, 'Unité invalide').nullable().optional();

const productBody = z.object({
  sku: z.string().trim().min(1).max(40),
  // Texte (zéros initiaux conservés), sans espace ni caractère de contrôle.
  barcode: z.string().trim().max(64).regex(/^[!-~]*$/, 'Code-barres : caractères imprimables sans espace uniquement').nullish().transform((v) => v || null),
  name: z.string().trim().min(1).max(120),
  variant: z.string().trim().max(60).nullish().transform((v) => v || null),
  categoryId: z.number().int().positive().nullish().transform((v) => v ?? null),
  /** Toutes les catégories, la principale en premier. Absent : inchangées (ou categoryId seule). */
  categories: z.array(z.object({ categoryId: z.number().int().positive(), quantity: z.number().int().min(0).max(100_000_000).default(0), unit: unitField, stock: z.number().int().min(0).max(MAX_QTY).optional() }))
    .max(20).refine((l) => new Set(l.map((x) => x.categoryId)).size === l.length, 'Matière première choisie deux fois').optional(),
  price: z.number().int().min(0).max(1_000_000_000),
  /** Famille (« Miel »…). Absent : inchangée. null ou vide : aucune. */
  family: z.string().max(60).nullable().optional().transform((v) => (v === undefined ? undefined : cleanFamily(v))),
  /** Prix d'achat d'un article avant remise. Absent : inchangé. null : non renseigné. */
  purchasePrice: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  /** Remise fournisseur sur un article, en millimes. Absent : inchangée. */
  purchaseDiscount: z.number().int().min(0).max(1_000_000_000).optional(),
  trackStock: z.boolean().default(true),
  /** Stock des catégories : prélevé à l'entrée en stock (true) ou à chaque vente (false). Absent : inchangé. */
  drawOnStock: z.boolean().optional(),
  lowStockThreshold: z.number().int().min(0).max(MAX_QTY).default(5),
  unit: unitField,
  unitQuantity: z.number().int().min(1, 'La quantité par article doit être supérieure à 0').max(100_000_000).optional(),
  ...photoFields,
  active: z.boolean().default(true),
});

const userBody = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9._-]{3,32}$/, 'Identifiant : 3 à 32 caractères (lettres sans accent, chiffres, . _ -)'),
  displayName: z.string().trim().min(1).max(80),
  role: z.enum(['admin', 'caissier']),
  /** Autorisations d'un caissier ; null : celles du rôle. Sans effet pour un administrateur, qui a tous les droits. */
  permissions: z.array(z.enum(GRANTS.map((g) => g.perm) as [Permission, ...Permission[]])).max(GRANTS.length).nullable().optional(),
  password: z.string().min(6, 'Mot de passe : 6 caractères minimum').max(128),
});

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { pool } = opts;
  const key = secretKey(opts.jwtSecret);
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 256 * 1024 });

  await app.register(helmet);
  if (!opts.disableRateLimit) await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

  // Numéro de modification : change dès qu'une donnée est enregistrée, quel que soit le poste. Gardé en mémoire :
  // les postes le demandent toutes les quelques secondes sans solliciter la base, et ne relisent que s'il a changé.
  const boot = randomUUID().slice(0, 8);
  let revision = 0;
  const currentRev = () => `${boot}-${revision}`;
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'GET' && reply.statusCode < 400 && !/^\/(auth\/log(in|out)|club\/(lookup|search))/.test(req.url)) revision++;
    if (!opts.compress || typeof payload !== 'string' || payload.length < 1500 || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return payload;
    reply.header('content-encoding', 'gzip').header('vary', 'accept-encoding').removeHeader('content-length');
    return gzipSync(payload);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.status(400).send({
        error: { code: 'VALIDATION', message: first ? `${first.path.join('.') || 'requête'} : ${first.message}` : 'Requête invalide', details: err.issues },
      });
    }
    if (isUniqueViolation(err)) {
      return reply.status(409).send({ error: { code: 'CONFLICT', message: 'Cette valeur existe déjà (référence, code-barres ou identifiant).' } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return reply.status(413).send({ error: { code: 'VALIDATION', message: 'Photo trop lourde : 5 Mo maximum.' } });
    if (status === 415) return reply.status(415).send({ error: { code: 'VALIDATION', message: 'Format non pris en charge : utilisez une image JPEG, PNG ou WebP.' } });
    if (status && status < 500) {
      return reply.status(status).send({ error: { code: status === 429 ? 'CONFLICT' : 'VALIDATION', message: (err as Error).message } });
    }
    req.log.error(err);
    // Colonne ou table inconnue : le programme est plus récent que la base.
    if (['42703', '42P01'].includes((err as { code?: string }).code ?? '')) {
      return reply.status(500).send({ error: { code: 'DB_OUTDATED', message: 'La base de données doit être mise à jour avant d’utiliser cette version.' } });
    }
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Erreur interne du serveur.' } });
  });

  const auth = async (req: FastifyRequest) => {
    req.user = await authenticate(req, pool, key);
  };
  const photoStorage = opts.photoStorage ?? null;
  /** Vide la file de suppression après une validation en base (sans bloquer la réponse). */
  const flushPhotoDeletions = () => {
    if (photoStorage) setImmediate(() => { cleanupPhotos(pool, photoStorage).catch((e) => app.log.warn({ err: e }, 'nettoyage des photos différé')); });
  };
  /** Message explicite quand un code-barres est déjà attribué. */
  const barcodeConflict = async (err: unknown, barcode: string | null) => {
    if (barcode && isUniqueViolation(err, 'products_barcode_key')) {
      const { rows: [o] } = await pool.query(`SELECT name, variant, sku FROM products WHERE barcode = $1`, [barcode]);
      return new ApiError('CONFLICT', `Code-barres ${barcode} déjà utilisé par « ${o ? `${o.name}${o.variant ? ' ' + o.variant : ''} (${o.sku})` : 'un autre article'} ».`, { field: 'barcode' });
    }
    return err;
  };

  // ---------- Santé ----------
  let warming: Promise<unknown> | null = null;
  app.get('/health', async (req) => {
    // Écran de connexion : ouvre d'avance les connexions à la base, pour que « Se connecter » réponde aussitôt.
    if ((req.query as { warm?: string }).warm) {
      await (warming ??= Promise.all(Array.from({ length: 5 }, () => pool.query('SELECT 1'))).finally(() => { warming = null; }));
    } else await pool.query('SELECT 1');
    return { ok: true, time: new Date().toISOString() };
  });

  /** Rien de confidentiel : un simple repère, sans lecture de la base. */
  app.get('/sync', async () => ({ rev: currentRev() }));

  // ---------- Authentification ----------
  /** Tout ce que le premier écran affiche, lu en une fois. */
  const loadStart = async (user: User): Promise<LoginStart> => {
    const rev = currentRev(); // avant la lecture : une modification simultanée sera relue
    const [settings, categories, products, cash] = await Promise.all([
      getSettings(pool), loadCategories(true), loadProducts(can(user, 'catalog.write')).then((l) => l.map((p) => hideCosts(p, can(user, 'catalog.write')))),
      can(user, 'cash.operate') ? loadCashSession(pool, 'open') : undefined,
    ]);
    return { rev, settings, categories, products, cash };
  };
  app.post('/auth/login', {
    // Derrière l'hébergeur, cf-connecting-ip est l'adresse réelle : x-forwarded-for peut être inventé par le client.
    config: opts.disableRateLimit ? {} : {
      rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (r: FastifyRequest) => String(r.headers['cf-connecting-ip'] ?? r.ip) },
    },
  }, async (req) => {
    const body = z.object({
      username: z.string().trim().min(1).max(64),
      password: z.string().min(1),
      station: z.string().trim().max(80).nullish(),
    }).parse(req.body);
    // Majuscules ou minuscules : même compte.
    const { rows } = await pool.query('SELECT * FROM users WHERE lower(username) = lower($1)', [body.username]);
    const row = rows[0];
    // Préparé pendant la vérification du mot de passe, envoyé seulement si elle réussit. En cas d'échec, l'application charge elle-même ses données.
    const ready = row?.active ? loadStart(rowToUser(row)).catch(() => null) : null;
    // Compare toujours un hash pour limiter les attaques par mesure du temps de réponse.
    const ok = await verifyPassword(body.password, row?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
    if (!row || !ok || !row.active) throw new ApiError('UNAUTHENTICATED', 'Identifiant ou mot de passe incorrect.');
    const [session, start] = await Promise.all([openSession(pool, row.id, body.station || null, req.ip ?? null), ready]);
    const token = await signToken(key, { id: row.id, role: row.role, tokenVersion: row.token_version }, session);
    return {
      token,
      user: rowToUser(row),
      start,
      session: { id: session.id, createdAt: session.createdAt.toISOString(), expiresAt: session.expiresAt.toISOString() },
    };
  });

  app.get('/auth/me', { onRequest: auth }, async (req) => {
    const { tokenVersion: _tv, sessionId, ...user } = req.user;
    const { rows } = await pool.query('SELECT created_at, expires_at FROM auth_sessions WHERE id = $1', [sessionId]);
    return {
      user,
      session: { id: sessionId, createdAt: new Date(rows[0].created_at).toISOString(), expiresAt: new Date(rows[0].expires_at).toISOString() },
    };
  });

  // « Mon profil » : activité du compte connecté, nom affiché et mot de passe.
  app.get('/auth/profile', { onRequest: auth }, async (req) => {
    const { rows: [r] } = await pool.query(
      `SELECT u.created_at,
              (SELECT count(*) FROM sales s WHERE s.cashier_id = u.id)::int AS sales_count,
              (SELECT count(*) FROM sales s WHERE s.cashier_id = u.id
                 AND s.created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Tunis')) AT TIME ZONE 'Africa/Tunis')::int AS sales_today,
              (SELECT count(*) FROM auth_sessions a WHERE a.user_id = u.id AND a.ended_at IS NULL AND a.expires_at > now())::int AS open_sessions
       FROM users u WHERE u.id = $1`,
      [req.user.id],
    );
    return { profile: { createdAt: new Date(r.created_at).toISOString(), salesCount: r.sales_count, salesToday: r.sales_today, openSessions: r.open_sessions } };
  });

  app.put('/auth/profile', {
    onRequest: auth,
    // Même limite que la connexion : le mot de passe actuel ne doit pas pouvoir être deviné par essais répétés.
    config: opts.disableRateLimit ? {} : { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req) => {
    const b = z.object({
      displayName: userBody.shape.displayName.optional(),
      currentPassword: z.string().min(1).max(128).optional(),
      newPassword: userBody.shape.password.optional(),
    }).parse(req.body);
    // Le nom figure sur les tickets : un caissier ne peut pas le changer lui-même.
    if (b.displayName !== undefined && b.displayName !== req.user.displayName) requirePermission(req.user, 'users.manage');
    // Seul un administrateur change les mots de passe : le sien ici, ceux des caissiers dans « Utilisateurs ».
    if (b.newPassword) requirePermission(req.user, 'users.manage');
    const hash = b.newPassword ? await hashPassword(b.newPassword) : null;
    const user = await withTransaction(pool, async (c) => {
      const { rows: [cur] } = await c.query('SELECT password_hash FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      if (hash && !(b.currentPassword && await verifyPassword(b.currentPassword, cur.password_hash))) {
        throw new ApiError('VALIDATION', 'Mot de passe actuel incorrect.');
      }
      const { rows: [u] } = await c.query(
        'UPDATE users SET display_name = coalesce($1, display_name), password_hash = coalesce($2, password_hash) WHERE id = $3 RETURNING *',
        [b.displayName ?? null, hash, req.user.id],
      );
      if (b.displayName) await c.query('UPDATE employees SET name = $1 WHERE user_id = $2', [b.displayName, req.user.id]);
      // Nouveau mot de passe : les autres postes sont déconnectés, la session en cours continue.
      if (hash) {
        await c.query(
          `UPDATE auth_sessions SET ended_at = now(), end_reason = 'compte_modifie' WHERE user_id = $1 AND id <> $2 AND ended_at IS NULL`,
          [req.user.id, req.user.sessionId],
        );
      }
      return u;
    });
    return { user: rowToUser(user) };
  });

  app.post('/auth/logout', { onRequest: auth }, async (req) => {
    await pool.query(
      `UPDATE auth_sessions SET ended_at = now(), end_reason = 'deconnexion' WHERE id = $1 AND ended_at IS NULL`,
      [req.user.sessionId],
    );
    return { ok: true };
  });

  // Sessions ouvertes (administrateur) : qui est connecté, depuis quel poste, dernière activité.
  app.get('/auth/sessions', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'sessions.manage');
    const { rows } = await pool.query(
      `SELECT s.*, u.display_name, u.role FROM auth_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.ended_at IS NULL AND s.expires_at > now() AND u.active
       ORDER BY s.last_seen_at DESC LIMIT 200`,
    );
    return { sessions: rows.map((r) => rowToAuthSession(r, req.user.sessionId)) };
  });

  app.post('/auth/sessions/:sid/revoke', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'sessions.manage');
    const { sid } = z.object({ sid: z.uuid() }).parse(req.params);
    if (sid === req.user.sessionId) throw new ApiError('VALIDATION', 'Pour fermer votre propre session, utilisez « Se déconnecter ».');
    const { rowCount } = await pool.query(
      `UPDATE auth_sessions SET ended_at = now(), end_reason = 'revoquee' WHERE id = $1 AND ended_at IS NULL`,
      [sid],
    );
    if (!rowCount) throw new ApiError('NOT_FOUND', 'Session introuvable ou déjà fermée.');
    return { ok: true };
  });

  // ---------- Catégories ----------
  /** Stock après un changement d'unité. Changement de mesure (pièces → grammes…) : même nombre d'articles, en deux mouvements tracés. */
  const convertStock = async (c: PoolClient, id: number, cur: { stock: number; unit: string | null; unit_quantity: number }, unit: string | null, unitQuantity: number, userId: number) => {
    if (sameMeasure(cur.unit, unit) || cur.stock <= 0) return cur.stock;
    const items = Math.floor(cur.stock / cur.unit_quantity);
    const stock = items * unitQuantity;
    if (stock > MAX_QTY) throw new ApiError('VALIDATION', 'Quantité par article trop grande pour le stock actuel.');
    const trace = (delta: number, after: number, u: string | null) => c.query(
      `INSERT INTO stock_movements (product_id, delta, stock_after, reason, user_id, note, unit) VALUES ($1,$2,$3,'ajustement',$4,$5,$6)`,
      [id, delta, after, userId, `Changement d’unité : ${items} article${items > 1 ? 's' : ''}`, u],
    );
    await trace(-cur.stock, 0, cur.unit);
    if (stock > 0) await trace(stock, stock, unit);
    return stock;
  };
  const categoryBody = z.object({
    name: z.string().trim().min(1).max(60),
    color: z.enum(CATEGORY_COLORS).default('olive'),
    active: z.boolean().default(true),
    unit: unitField,
    /** Stock commun de la catégorie. Absent : inchangé. null : non suivi. */
    stock: z.number().int().min(0).max(MAX_QTY).nullable().optional(),
    lowStockThreshold: z.number().int().min(0).max(MAX_QTY).optional(),
    /** Propose la quantité consommée aux produits de la catégorie qui n'en ont pas, d'après leur contenance. */
    applyUnit: z.boolean().default(false),
    ...photoFields,
  });
  const CATEGORY_COUNTS = `(SELECT count(*) FROM product_categories pc WHERE pc.category_id = c.id)::int AS product_count,
    (SELECT min(pc.quantity) FROM product_categories pc JOIN products p ON p.id = pc.product_id
      WHERE pc.category_id = c.id AND pc.quantity > 0 AND p.active AND p.price_millimes > 0) AS smallest_use`;
  const traceCategory = (c: PoolClient, id: number, delta: number, after: number, reason: string, unit: string | null, userId: number, note: string | null) => c.query(
    'INSERT INTO stock_movements (category_id, delta, stock_after, reason, user_id, note, unit) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, delta, after, reason, userId, note, unit],
  );
  const loadCategory = async (c: PoolClient, id: number) => (await c.query(
    `SELECT c.*, ${CATEGORY_COUNTS} FROM categories c WHERE c.id = $1`, [id],
  )).rows[0];

  const loadCategories = async (includeInactive: boolean) => {
    const { rows } = await pool.query(
      `SELECT c.*, ${CATEGORY_COUNTS}
       FROM categories c ${includeInactive ? '' : 'WHERE c.active'} ORDER BY c.sort_order, c.name`,
    );
    return rows.map(rowToCategory);
  };

  app.get('/categories', { onRequest: auth }, async (req) => {
    const q = z.object({ includeInactive: z.enum(['true', 'false']).optional() }).parse(req.query);
    return { categories: await loadCategories(q.includeInactive === 'true') };
  });

  app.post('/categories', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const b = categoryBody.extend({ sortOrder: z.number().int().min(0).max(100_000).optional() }).parse(req.body);
    const category = await withTransaction(pool, async (c) => {
      const { rows: [{ id }] } = await c.query(
        `INSERT INTO categories (name, color, active, sort_order, unit, stock, low_stock_threshold)
         VALUES ($1, $2, $3, coalesce($4, (SELECT coalesce(max(sort_order), 0) + 10 FROM categories)), $5, $6, $7)
         RETURNING id`,
        [b.name, b.color, b.active, b.sortOrder ?? null, b.unit ?? null, b.stock ?? null, b.lowStockThreshold ?? 0],
      );
      if (b.stock) await traceCategory(c, id, b.stock, b.stock, 'inventaire', b.unit ?? null, req.user.id, 'Stock initial');
      if (b.photoUploadId) await attachPhoto(c, 'category', id, b.photoUploadId, req.user.id);
      return loadCategory(c, id);
    });
    return { category: rowToCategory(category) };
  });

  app.put('/categories/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { id } = idParam.parse(req.params);
    const b = categoryBody.parse(req.body);
    const category = await withTransaction(pool, async (c) => {
      const { rows: [cur] } = await c.query('SELECT unit, stock, low_stock_threshold FROM categories WHERE id = $1 FOR NO KEY UPDATE', [id]);
      if (!cur) throw new ApiError('NOT_FOUND', 'Matière première introuvable.');
      const unit: string | null = b.unit === undefined ? cur.unit : b.unit;
      const before = (cur.stock ?? 0) as number;
      const stock: number | null = b.stock === undefined ? cur.stock : b.stock;
      const converted = !sameMeasure(cur.unit, unit);
      if (stock !== cur.stock) requirePermission(req.user, 'stock.write');
      // 5 pièces ne font pas 5 g : le stock doit être ressaisi dans la nouvelle unité.
      if (converted && before > 0 && b.stock === undefined) throw new ApiError('VALIDATION', 'L’unité change : indiquez aussi le stock de la matière première dans la nouvelle unité.');
      await c.query(
        'UPDATE categories SET name = $1, color = $2, active = $3, unit = $5, stock = $6, low_stock_threshold = $7 WHERE id = $4',
        [b.name, b.color, b.active, id, unit, stock, b.lowStockThreshold ?? cur.low_stock_threshold],
      );
      const after = stock ?? 0;
      if (converted) {
        if (before > 0) await traceCategory(c, id, -before, 0, 'ajustement', cur.unit, req.user.id, 'Changement d’unité');
        if (after > 0) await traceCategory(c, id, after, after, 'inventaire', unit, req.user.id, before > 0 ? 'Changement d’unité' : null);
        await c.query('UPDATE product_categories SET quantity = 0, drawn = 0 WHERE category_id = $1', [id]);
      } else if (after !== before) {
        await traceCategory(c, id, after - before, after, 'inventaire', unit, req.user.id, stock === null ? 'Stock de la matière première non suivi' : null);
      }
      if (b.applyUnit) await fillQuantities(c, id, unit);
      if (b.photoUploadId) await attachPhoto(c, 'category', id, b.photoUploadId, req.user.id);
      else if (b.removePhoto) await removePhoto(c, 'category', id);
      return loadCategory(c, id);
    });
    if (b.photoUploadId || b.removePhoto) flushPhotoDeletions();
    return { category: rowToCategory(category) };
  });

  // Nouvel ordre d'affichage (liste complète des identifiants, dans l'ordre voulu).
  app.post('/categories/reorder', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { ids } = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }).parse(req.body);
    await pool.query(
      `UPDATE categories c SET sort_order = o.ord * 10
       FROM unnest($1::int[]) WITH ORDINALITY AS o(id, ord) WHERE c.id = o.id`,
      [ids],
    );
    return { categories: await loadCategories(true) };
  });

  app.delete('/categories/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { id } = idParam.parse(req.params);
    await withTransaction(pool, async (c) => {
      const { rows } = await c.query('SELECT id FROM categories WHERE id = $1 FOR UPDATE', [id]);
      if (!rows[0]) throw new ApiError('NOT_FOUND', 'Matière première introuvable.');
      const { rows: [{ count }] } = await c.query('SELECT count(*)::int AS count FROM product_categories WHERE category_id = $1', [id]);
      if (count > 0) {
        throw new ApiError('CONFLICT', `Cette matière première contient ${count} produit${count > 1 ? 's' : ''} : déplacez-les ou désactivez la matière première.`);
      }
      const { rows: [{ sold }] } = await c.query('SELECT EXISTS (SELECT 1 FROM stock_movements WHERE category_id = $1 AND sale_id IS NOT NULL) AS sold', [id]);
      if (sold) throw new ApiError('CONFLICT', 'Des ventes ont déjà utilisé le stock de cette matière première : masquez-la au lieu de la supprimer.');
      await queueCurrentPhoto(c, 'category', id, 'supprimee');
      await c.query('DELETE FROM stock_movements WHERE category_id = $1', [id]);
      await c.query('DELETE FROM categories WHERE id = $1', [id]);
    });
    flushPhotoDeletions();
    return { ok: true };
  });

  // ---------- Produits ----------
  const PRODUCT_ORDER = 'ORDER BY c.sort_order NULLS LAST, p.name, p.variant';
  const loadProducts = async (includeInactive: boolean) =>
    (await pool.query(`${PRODUCT_SELECT} ${includeInactive ? '' : 'WHERE p.active'} ${PRODUCT_ORDER}`)).rows.map(rowToProduct);
  const labelOf = (p: { name: string; variant: string | null }) => [p.name, p.variant].filter(Boolean).join(' ');
  const product = (r: Record<string, unknown>, user: AuthUser) => hideCosts(rowToProduct(r), can(user, 'catalog.write'));
  /** Famille déjà connue, quelle que soit la casse (« miel » rejoint « Miel ») : une seule orthographe par famille. */
  const familyOf = async (c: PoolClient, family: string | null) => {
    if (!family) return null;
    const { rows: [r] } = await c.query('SELECT family FROM products WHERE lower(family) = lower($1) ORDER BY id LIMIT 1', [family]);
    return (r?.family as string | undefined) ?? family;
  };
  /** Prix d'achat et remise : la remise ne dépasse jamais le prix d'achat. */
  const purchaseOf = (price: number | null, discount: number) => {
    if (discount > 0 && (price === null || discount > price)) throw new ApiError('VALIDATION', 'La remise fournisseur dépasse le prix d’achat.');
    return { price, discount: price === null ? 0 : discount };
  };

  app.get('/products', { onRequest: auth }, async (req) => {
    const q = z.object({
      q: z.string().trim().max(100).optional(),
      categoryId: z.coerce.number().int().positive().optional(),
      includeInactive: z.enum(['true', 'false']).optional(),
    }).parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.includeInactive !== 'true') where.push('p.active');
    if (q.categoryId) { params.push(q.categoryId); where.push(`EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.category_id = $${params.length})`); }
    if (q.q) {
      params.push(`%${q.q.toLowerCase()}%`);
      const i = params.length;
      params.push(q.q);
      where.push(`(lower(p.name) LIKE $${i} OR lower(coalesce(p.variant,'')) LIKE $${i} OR lower(coalesce(p.family,'')) LIKE $${i} OR lower(p.sku) LIKE $${i} OR p.barcode = $${i + 1})`);
    }
    const { rows } = await pool.query(
      `${PRODUCT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${PRODUCT_ORDER}`,
      params,
    );
    return { products: rows.map((r) => product(r, req.user)) };
  });

  app.get('/products/by-barcode/:code', { onRequest: auth }, async (req) => {
    const { code } = z.object({ code: z.string().trim().min(1).max(64) }).parse(req.params);
    const { rows } = await pool.query(`${PRODUCT_SELECT} WHERE p.barcode = $1 LIMIT 1`, [code]);
    if (!rows[0]) throw new ApiError('NOT_FOUND', `Code-barres inconnu : ${code}`);
    return { product: product(rows[0], req.user) };
  });

  app.post('/products', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const b = productBody.extend({ initialStock: z.number().int().min(0).max(MAX_QTY).default(0) }).parse(req.body);
    const links = b.categories ?? (b.categoryId ? [{ categoryId: b.categoryId, quantity: 0 }] : []);
    const unitQuantity = b.unit ? b.unitQuantity ?? 1 : 1;
    const drawOnStock = b.drawOnStock ?? true;
    const purchase = purchaseOf(b.purchasePrice ?? null, b.purchaseDiscount ?? 0);
    const created = await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO products (sku, barcode, name, variant, category_id, price_millimes, stock, track_stock, low_stock_threshold, active, unit, unit_quantity, draw_on_stock,
           family, purchase_price_millimes, purchase_discount_millimes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [b.sku, b.barcode, b.name, b.variant, null, b.price, b.initialStock, b.trackStock, b.lowStockThreshold, b.active,
          b.unit ?? null, unitQuantity, drawOnStock, await familyOf(c, b.family ?? null), purchase.price, purchase.discount],
      );
      const id = rows[0].id;
      await setLinks(c, { id, label: labelOf(b) }, links, null, { items: Math.floor(b.initialStock / unitQuantity), draw: drawOnStock && b.trackStock }, req.user);
      await c.query('UPDATE products SET category_id = $1 WHERE id = $2', [links[0]?.categoryId ?? null, id]);
      if (b.initialStock > 0) {
        await c.query(
          `INSERT INTO stock_movements (product_id, delta, stock_after, reason, user_id, note, unit, unit_cost_millimes) VALUES ($1,$2,$2,'inventaire',$3,'Stock initial',$4,$5)`,
          [id, b.initialStock, req.user.id, b.unit ?? null, purchase.price === null ? null : purchase.price - purchase.discount],
        );
      }
      if (b.photoUploadId) await attachPhoto(c, 'product', id, b.photoUploadId, req.user.id);
      return (await c.query(`${PRODUCT_SELECT} WHERE p.id = $1`, [id])).rows[0];
    }).catch(async (e) => { throw await barcodeConflict(e, b.barcode); });
    return { product: product(created, req.user) };
  });

  app.put('/products/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { id } = idParam.parse(req.params);
    const b = productBody.parse(req.body);
    const updated = await withTransaction(pool, async (c) => {
      const { rows: [cur] } = await c.query(
        'SELECT stock, unit, unit_quantity, category_id, track_stock, draw_on_stock, family, purchase_price_millimes, purchase_discount_millimes FROM products WHERE id = $1 FOR UPDATE', [id]);
      if (!cur) throw new ApiError('NOT_FOUND', 'Produit introuvable.');
      // Sans liste de catégories : celles du produit restent, sauf si la principale change.
      const links = b.categories ?? (b.categoryId === cur.category_id ? null : b.categoryId ? [{ categoryId: b.categoryId, quantity: 0 }] : []);
      const mainCategory = links ? links[0]?.categoryId ?? null : cur.category_id;
      const unit: string | null = b.unit === undefined ? cur.unit : b.unit;
      const unitQuantity: number = unit === null ? 1 : b.unitQuantity ?? cur.unit_quantity;
      const stock = await convertStock(c, id, cur, unit, unitQuantity, req.user.id);
      const drawOnStock: boolean = b.drawOnStock ?? cur.draw_on_stock;
      const family = b.family === undefined ? cur.family : await familyOf(c, b.family);
      const purchase = purchaseOf(b.purchasePrice === undefined ? cur.purchase_price_millimes : b.purchasePrice,
        b.purchaseDiscount ?? (b.purchasePrice === undefined ? Number(cur.purchase_discount_millimes) : 0));
      await setLinks(c, { id, label: labelOf(b) }, links,
        { items: Math.floor(cur.stock / cur.unit_quantity), draw: cur.draw_on_stock && cur.track_stock },
        { items: Math.floor(stock / unitQuantity), draw: drawOnStock && b.trackStock }, req.user);
      await c.query(
        `UPDATE products SET sku=$1, barcode=$2, name=$3, variant=$4, category_id=$5, price_millimes=$6, track_stock=$7,
           low_stock_threshold=$8, active=$9, unit=$11, unit_quantity=$12, stock=$13, draw_on_stock=$14,
           family=$15, purchase_price_millimes=$16, purchase_discount_millimes=$17, updated_at=now() WHERE id=$10`,
        [b.sku, b.barcode, b.name, b.variant, mainCategory, b.price, b.trackStock, b.lowStockThreshold, b.active, id, unit, unitQuantity, stock, drawOnStock,
          family, purchase.price, purchase.discount],
      );
      // Remplacement : l'ancienne photo n'est mise en file de suppression qu'une fois la nouvelle enregistrée (même transaction).
      if (b.photoUploadId) await attachPhoto(c, 'product', id, b.photoUploadId, req.user.id);
      else if (b.removePhoto) await removePhoto(c, 'product', id);
      return (await c.query(`${PRODUCT_SELECT} WHERE p.id = $1`, [id])).rows[0];
    }).catch(async (e) => { throw await barcodeConflict(e, b.barcode); });
    if (b.photoUploadId || b.removePhoto) flushPhotoDeletions();
    return { product: product(updated, req.user) };
  });

  // Familles : renommer (ou fusionner avec une famille existante) ou retirer une famille de tous ses produits.
  app.post('/families/rename', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const b = z.object({
      from: z.string().trim().min(1).max(60),
      /** null ou vide : les produits n'ont plus de famille. */
      to: z.string().max(60).nullable().transform((v) => cleanFamily(v)),
    }).parse(req.body);
    const count = await withTransaction(pool, async (c) => {
      // Vers une famille existante sous une autre casse : son orthographe est gardée (fusion).
      const { rows: [same] } = b.to ? await c.query('SELECT family FROM products WHERE lower(family) = lower($1) AND lower(family) <> lower($2) LIMIT 1', [b.to, b.from]) : { rows: [] };
      const { rowCount } = await c.query('UPDATE products SET family = $1, updated_at = now() WHERE lower(family) = lower($2)', [same?.family ?? b.to, b.from]);
      return rowCount ?? 0;
    });
    if (!count) throw new ApiError('NOT_FOUND', `Aucun produit dans la famille « ${b.from} ».`);
    return { updated: count };
  });

  app.get('/products/:id/stats', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { id } = idParam.parse(req.params);
    const { rows: [r] } = await pool.query(
      `SELECT count(DISTINCT l.sale_id)::int AS sales_count, coalesce(sum(l.quantity), 0)::int AS quantity,
              coalesce(sum(l.line_total_millimes), 0)::bigint AS amount, max(s.created_at) AS last_sale_at
       FROM products p LEFT JOIN sale_lines l ON l.product_id = p.id LEFT JOIN sales s ON s.id = l.sale_id
       WHERE p.id = $1 GROUP BY p.id`,
      [id],
    );
    if (!r) throw new ApiError('NOT_FOUND', 'Produit introuvable.');
    return {
      stats: { salesCount: r.sales_count, quantitySold: r.quantity, amount: Number(r.amount), lastSaleAt: r.last_sale_at ? new Date(r.last_sale_at).toISOString() : null },
    };
  });

  // Suppression définitive, réservée aux produits jamais vendus (tickets et revenus y font référence) : sinon, désactiver.
  app.delete('/products/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'catalog.write');
    const { id } = idParam.parse(req.params);
    await withTransaction(pool, async (c) => {
      // Même verrou que l'encaissement : une vente simultanée passe entièrement avant ou après.
      const { rows: [p] } = await c.query('SELECT name, variant FROM products WHERE id = $1 FOR UPDATE', [id]);
      if (!p) throw new ApiError('NOT_FOUND', 'Produit introuvable.');
      const { rows: [{ sold }] } = await c.query('SELECT EXISTS (SELECT 1 FROM sale_lines WHERE product_id = $1) AS sold', [id]);
      if (sold) throw new ApiError('CONFLICT', `« ${p.name} » a déjà été vendu : retirez-le de la vente au lieu de le supprimer.`);
      await queueCurrentPhoto(c, 'product', id, 'supprimee');
      // Ce qui avait été prélevé pour ses articles revient aux catégories.
      await setLinks(c, { id, label: labelOf(p) }, [], null, { items: 0, draw: false }, req.user);
      await c.query('DELETE FROM stock_movements WHERE product_id = $1', [id]);
      await c.query('DELETE FROM products WHERE id = $1', [id]);
    });
    flushPhotoDeletions();
    return { ok: true };
  });

  // ---------- Photos produits et catégories (UploadThing, côté serveur uniquement) ----------
  app.get('/photos/status', { onRequest: auth }, async () => ({
    enabled: !!photoStorage, maxBytes: PHOTO_MAX_BYTES, types: PHOTO_TYPES,
  }));

  await app.register(async (scope) => {
    // Corps binaire limité à 5 Mo, lu seulement après l'authentification et le contrôle des droits.
    scope.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: PHOTO_MAX_BYTES },
      (_req, body, done) => done(null, body));
    scope.post('/photos', {
      bodyLimit: PHOTO_MAX_BYTES,
      onRequest: async (req, reply) => {
        await auth(req);
        requirePermission(req.user, 'catalog.write');
        if (!photoStorage) throw new ApiError('PHOTOS_DISABLED', 'Photos non configurées sur le serveur (variable UPLOADTHING_TOKEN).');
        const len = Number(req.headers['content-length'] ?? 0);
        if (len > PHOTO_MAX_BYTES) return reply.status(413).send({ error: { code: 'VALIDATION', message: 'Photo trop lourde : 5 Mo maximum.' } });
      },
    }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) throw new ApiError('VALIDATION', 'Format non pris en charge : utilisez une image JPEG, PNG ou WebP.');
      const declared = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const r = await receivePhoto(pool, photoStorage!, req.user.id, declared === 'application/octet-stream' ? undefined : declared, req.body);
      return reply.status(201).send(r);
    });
  });

  // ---------- Stocks ----------
  app.get('/stock/movements', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'stock.read');
    const q = z.object({
      productId: z.coerce.number().int().positive().optional(),
      categoryId: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }).parse(req.query);
    const params: unknown[] = [q.limit];
    let where = '';
    if (q.productId) { params.push(q.productId); where = 'WHERE m.product_id = $2'; }
    else if (q.categoryId) { params.push(q.categoryId); where = 'WHERE m.category_id = $2'; }
    const { rows } = await pool.query(
      `SELECT m.*, p.name AS product_name, p.variant AS product_variant, k.name AS movement_category, s.ticket_number, u.display_name AS user_name
       FROM stock_movements m LEFT JOIN products p ON p.id = m.product_id LEFT JOIN categories k ON k.id = m.category_id
       LEFT JOIN sales s ON s.id = m.sale_id LEFT JOIN users u ON u.id = m.user_id
       ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT $1`,
      params,
    );
    return { movements: rows.map((r) => hideCosts(rowToMovement(r), can(req.user, 'catalog.write'))) };
  });

  app.post('/stock/adjustments', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'stock.write');
    const b = z.object({
      productId: z.number().int().positive().optional(),
      categoryId: z.number().int().positive().optional(),
      mode: z.enum(['delta', 'set']),
      value: z.number().int().min(-MAX_QTY).max(MAX_QTY),
      reason: z.enum(['reapprovisionnement', 'ajustement', 'inventaire']),
      note: z.string().trim().max(200).nullish(),
      /** Produit : prélève ou rend aussi le stock des catégories. Absent : oui, sauf pour un ajustement (casse, perte). */
      updateCategories: z.boolean().optional(),
      /** Réapprovisionnement d'un produit : prix d'achat de la livraison (par article), enregistré sur la fiche. */
      purchase: z.object({
        price: z.number().int().min(0).max(1_000_000_000),
        discount: z.number().int().min(0).max(1_000_000_000).default(0),
        /** Nouveau prix de vente (marge appliquée au nouveau prix d'achat). Absent : inchangé. */
        salePrice: z.number().int().min(0).max(1_000_000_000).optional(),
      }).optional(),
    }).refine((x) => !x.productId !== !x.categoryId, 'Choisissez un produit ou une matière première')
      .refine((x) => !x.purchase || (x.productId && x.reason === 'reapprovisionnement'), 'Le prix d’achat se saisit avec un réapprovisionnement de produit')
      .parse(req.body);
    if (b.purchase) requirePermission(req.user, 'catalog.write');
    const purchase = b.purchase && purchaseOf(b.purchase.price, b.purchase.discount);
    const next = (current: number, unit: string | null) => {
      const n = b.mode === 'set' ? b.value : current + b.value;
      if (n < 0) throw new ApiError('INSUFFICIENT_STOCK', `Le stock ne peut pas devenir négatif (stock actuel : ${formatQty(current, unit)}).`);
      if (n > MAX_QTY) throw new ApiError('VALIDATION', 'Quantité de stock trop grande.');
      return n;
    };
    if (b.categoryId) {
      const id = b.categoryId;
      const category = await withTransaction(pool, async (c) => {
        const { rows: [cur] } = await c.query('SELECT stock, unit FROM categories WHERE id = $1 FOR NO KEY UPDATE', [id]);
        if (!cur) throw new ApiError('NOT_FOUND', 'Matière première introuvable.');
        // Premier mouvement d'une catégorie non suivie : son stock commence à 0.
        const stock = next(cur.stock ?? 0, cur.unit);
        if (stock === cur.stock) throw new ApiError('VALIDATION', 'Aucun changement de stock.');
        // Premier stock sans seuil : un seuil est proposé, sinon aucune alerte « stock bas » ne serait donnée.
        await c.query('UPDATE categories SET stock = $1, low_stock_threshold = CASE WHEN $3::boolean AND low_stock_threshold = 0 THEN $4 ELSE low_stock_threshold END WHERE id = $2',
          [stock, id, cur.stock === null, suggestedThreshold(stock)]);
        const delta = stock - (cur.stock ?? 0);
        if (delta) await traceCategory(c, id, delta, stock, b.reason, cur.unit, req.user.id, b.note ?? null);
        return loadCategory(c, id);
      });
      return { category: rowToCategory(category) };
    }
    const adjusted = await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        'SELECT id, name, variant, stock, unit, unit_quantity, track_stock, draw_on_stock, purchase_price_millimes, purchase_discount_millimes FROM products WHERE id = $1 FOR UPDATE', [b.productId]);
      if (!rows[0]) throw new ApiError('NOT_FOUND', 'Produit introuvable.');
      const current = rows[0].stock as number;
      const stock = next(current, rows[0].unit);
      const delta = stock - current;
      if (delta === 0) throw new ApiError('VALIDATION', 'Aucun changement de stock.');
      await c.query('UPDATE products SET stock = $1, updated_at = now() WHERE id = $2', [stock, b.productId]);
      if (purchase) {
        await c.query(
          'UPDATE products SET purchase_price_millimes = $1, purchase_discount_millimes = $2, price_millimes = coalesce($3, price_millimes) WHERE id = $4',
          [purchase.price, purchase.discount, b.purchase!.salePrice ?? null, b.productId],
        );
      }
      // Coût d'un article de la livraison : celui saisi, sinon celui de la fiche.
      const cost = purchase ? purchase.price! - purchase.discount
        : b.reason === 'reapprovisionnement' && rows[0].purchase_price_millimes !== null ? Number(rows[0].purchase_price_millimes) - Number(rows[0].purchase_discount_millimes) : null;
      await c.query(
        'INSERT INTO stock_movements (product_id, delta, stock_after, reason, user_id, note, unit, unit_cost_millimes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [b.productId, delta, stock, b.reason, req.user.id, b.note ?? null, rows[0].unit, cost],
      );
      const per = rows[0].unit_quantity as number;
      await drawForItems(c, { id: rows[0].id, label: labelOf(rows[0]), draw: rows[0].draw_on_stock && rows[0].track_stock },
        Math.floor(stock / per) - Math.floor(current / per), b.updateCategories ?? b.reason !== 'ajustement', req.user);
      return (await c.query(`${PRODUCT_SELECT} WHERE p.id = $1`, [b.productId])).rows[0];
    });
    return { product: product(adjusted, req.user) };
  });

  // ---------- Ventes ----------
  app.post('/sales', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'sale.create');
    const body = checkoutSchema.parse(req.body) as CheckoutRequest;
    const result = await checkout(pool, req.user, body);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });

  app.get('/sales/by-key/:key', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'sale.read');
    const { key: k } = z.object({ key: z.uuid() }).parse(req.params);
    const sale = await loadSale(pool, 'idempotency_key', k);
    if (!sale) throw new ApiError('NOT_FOUND', 'Aucune vente enregistrée pour cette clé.');
    return { sale };
  });

  app.get('/sales/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'sale.read');
    const { id } = idParam.parse(req.params);
    if (req.user.role !== 'admin' && !(await pool.query('SELECT 1 FROM sales WHERE id = $1 AND cashier_id = $2', [id, req.user.id])).rows.length) {
      throw new ApiError('NOT_FOUND', 'Vente introuvable.');
    }
    const sale = await loadSale(pool, 'id', id);
    if (!sale) throw new ApiError('NOT_FOUND', 'Vente introuvable.');
    return { sale };
  });

  app.post('/sales/:id/returns', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'sale.refund');
    const { id } = idParam.parse(req.params);
    return reply.status(201).send({ sale: await createReturn(pool, req.user, id, returnSchema.parse(req.body)) });
  });

  app.get('/sales', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'sale.read');
    const q = z.object({
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      q: z.string().trim().max(40).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      beforeId: z.coerce.number().int().positive().optional(),
    }).parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    // Un caissier ne voit que ses propres ventes, liste et totaux compris.
    if (req.user.role !== 'admin') { params.push(req.user.id); where.push(`s.cashier_id = $${params.length}`); }
    // Bornes de dates interprétées dans le fuseau de Tunis.
    if (q.from) { params.push(q.from); where.push(`s.created_at >= ($${params.length}::date)::timestamp AT TIME ZONE 'Africa/Tunis'`); }
    if (q.to) { params.push(q.to); where.push(`s.created_at < ($${params.length}::date + 1)::timestamp AT TIME ZONE 'Africa/Tunis'`); }
    if (q.q) { params.push(`%${q.q.toUpperCase()}%`); where.push(`s.ticket_number LIKE $${params.length}`); }
    // Le résumé porte sur toute la période filtrée ; la pagination ne s'applique qu'à la liste.
    const filter = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const { rows: [sum] } = await pool.query(
      `SELECT count(*)::int AS count, coalesce(sum(total_millimes),0)::bigint AS total,
              coalesce(sum(total_millimes) FILTER (WHERE payment_method='especes'),0)::bigint AS cash,
              coalesce(sum(total_millimes) FILTER (WHERE payment_method='carte'),0)::bigint AS card,
              coalesce(sum(refunded_millimes),0)::bigint AS refunded
       FROM sales s ${filter}`,
      params,
    );
    const listParams = [...params];
    const listWhere = [...where];
    if (q.beforeId) { listParams.push(q.beforeId); listWhere.push(`s.id < $${listParams.length}`); }
    listParams.push(q.limit);
    const { rows } = await pool.query(
      `SELECT s.id, s.ticket_number, s.created_at, s.total_millimes, s.refunded_millimes, s.returned_millimes, s.payment_method, u.display_name AS cashier_name,
              (SELECT coalesce(sum(quantity),0) FROM sale_lines l WHERE l.sale_id = s.id)::int AS items
       FROM sales s JOIN users u ON u.id = s.cashier_id
       ${listWhere.length ? 'WHERE ' + listWhere.join(' AND ') : ''}
       ORDER BY s.id DESC LIMIT $${listParams.length}`,
      listParams,
    );
    return {
      sales: rows.map((r) => ({
        id: r.id, ticketNumber: r.ticket_number, createdAt: new Date(r.created_at).toISOString(),
        total: r.total_millimes, refunded: r.refunded_millimes, returned: r.returned_millimes > 0, paymentMethod: r.payment_method, cashierName: r.cashier_name, items: r.items,
      })),
      summary: { count: sum.count, total: sum.total, cash: sum.cash, card: sum.card, refunded: sum.refunded },
    };
  });

  // ---------- Caisse (tiroir) ----------
  const amount = z.number().int().min(0).max(1_000_000_000);

  app.get('/cash/current', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'cash.operate');
    const session = await loadCashSession(pool, 'open');
    return { session, report: session ? await cashReport(pool, session.id) : null };
  });

  app.post('/cash/open', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'cash.operate');
    const b = z.object({ openingFloat: amount, note: z.string().trim().max(300).nullish() }).parse(req.body);
    try {
      const { rows } = await pool.query(
        'INSERT INTO cash_sessions (opened_by, opening_float_millimes, note) VALUES ($1, $2, $3) RETURNING id',
        [req.user.id, b.openingFloat, b.note || null],
      );
      return reply.status(201).send({ session: await loadCashSession(pool, rows[0].id) });
    } catch (err) {
      if (isUniqueViolation(err, 'cash_sessions_single_open')) {
        throw new ApiError('CONFLICT', 'La caisse est déjà ouverte.');
      }
      throw err;
    }
  });

  app.post('/cash/movements', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'cash.operate');
    const b = z.object({
      kind: z.enum(['entree', 'sortie']),
      amount: amount.min(1),
      reason: z.string().trim().min(1, 'Motif obligatoire').max(120),
    }).parse(req.body);
    const session = await withTransaction(pool, async (c) => {
      const { rows: [open] } = await c.query('SELECT id FROM cash_sessions WHERE closed_at IS NULL FOR UPDATE');
      if (!open) throw new ApiError('CASH_CLOSED', 'La caisse est fermée.');
      if (b.kind === 'sortie') {
        const current = (await loadCashSession(c, open.id))!;
        if (b.amount > current.expectedCash) {
          throw new ApiError('VALIDATION', 'Sortie supérieure aux espèces attendues dans le tiroir.', { available: current.expectedCash });
        }
      }
      await c.query(
        'INSERT INTO cash_movements (cash_session_id, kind, amount_millimes, reason, user_id) VALUES ($1, $2, $3, $4, $5)',
        [open.id, b.kind, b.amount, b.reason, req.user.id],
      );
      return loadCashSession(c, open.id);
    });
    return reply.status(201).send({ session });
  });

  // Clôture : le serveur fige les espèces attendues ; l'écart (compté − attendu) figure au rapport Z.
  app.post('/cash/close', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'cash.operate');
    const b = z.object({
      sessionId: z.number().int().positive(),
      countedCash: amount,
      note: z.string().trim().max(300).nullish(),
    }).parse(req.body);
    const report = await withTransaction(pool, async (c) => {
      const { rows: [open] } = await c.query('SELECT id, note FROM cash_sessions WHERE closed_at IS NULL FOR UPDATE');
      if (!open) throw new ApiError('CASH_CLOSED', 'La caisse est déjà clôturée.');
      if (open.id !== b.sessionId) throw new ApiError('CONFLICT', 'La session de caisse a changé : rechargez l’écran.');
      const live = (await loadCashSession(c, open.id))!;
      const note = [open.note, b.note].filter(Boolean).join(' — ') || null;
      await c.query(
        `UPDATE cash_sessions SET closed_at = now(), closed_by = $1, expected_cash_millimes = $2, counted_cash_millimes = $3, note = $4
         WHERE id = $5`,
        [req.user.id, live.expectedCash, b.countedCash, note, open.id],
      );
      return cashReport(c, open.id);
    });
    return { report };
  });

  app.get('/cash/sessions', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'cash.manage');
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) }).parse(req.query);
    return { sessions: await listCashSessions(pool, q.limit) };
  });

  app.get('/cash/sessions/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'cash.operate');
    const { id } = idParam.parse(req.params);
    const report = await cashReport(pool, id);
    if (!report) throw new ApiError('NOT_FOUND', 'Session de caisse introuvable.');
    // Un caissier ne consulte que la session ouverte (ou celle qu'il vient de clôturer, renvoyée par /cash/close).
    if (!can(req.user, 'cash.manage') && report.session.status !== 'ouverte') {
      throw new ApiError('FORBIDDEN', 'Historique des caisses réservé à un administrateur.');
    }
    return { report };
  });

  // ---------- Revenus ----------
  app.get('/reports/revenue', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'reports.read');
    const q = z.object({ from: z.iso.date(), to: z.iso.date() }).parse(req.query);
    if (q.from > q.to) throw new ApiError('VALIDATION', 'La date de début doit précéder la date de fin.');
    if (daysBetween(q.from, q.to) > 366) throw new ApiError('VALIDATION', 'Période limitée à 366 jours.');
    return { report: await revenueReport(pool, q.from, q.to) };
  });

  registerHr(app, pool, auth);
  registerPayroll(app, pool, auth);
  registerClub(app, pool, auth, !!opts.disableRateLimit, opts.messaging ?? (() => messagingFromEnv({})));

  // ---------- Paramètres boutique ----------
  app.get('/settings', { onRequest: auth }, async () => ({ settings: await getSettings(pool) }));

  app.put('/settings', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'settings.write');
    const s = settingsSchema.parse(req.body) as ShopSettings;
    return { settings: await saveSettings(pool, s) };
  });

  // ---------- Utilisateurs ----------
  const USER_SELECT = `
    SELECT u.*,
           (SELECT max(last_seen_at) FROM auth_sessions a WHERE a.user_id = u.id) AS last_seen_at,
           (SELECT count(*) FROM auth_sessions a WHERE a.user_id = u.id AND a.ended_at IS NULL AND a.expires_at > now())::int AS open_sessions,
           (SELECT count(*) FROM sales s WHERE s.cashier_id = u.id)::int AS sales_count
    FROM users u`;
  const loadUser = async (db: Pool | PoolClient, id: number) => {
    const { rows } = await db.query(`${USER_SELECT} WHERE u.id = $1`, [id]);
    return rows[0] ? rowToUserSummary(rows[0]) : null;
  };
  /** Refuse toute opération qui laisserait la boutique sans administrateur actif. */
  const assertOtherActiveAdmin = async (db: Pool | PoolClient, id: number) => {
    const { rows: [{ n }] } = await db.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active AND id <> $1`, [id]);
    if (n === 0) throw new ApiError('VALIDATION', 'Il doit toujours rester au moins un administrateur actif.');
  };

  app.get('/users', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'users.manage');
    const { rows } = await pool.query(`${USER_SELECT} ORDER BY u.active DESC, u.role, u.display_name`);
    return { users: rows.map(rowToUserSummary) };
  });

  app.post('/users', { onRequest: auth }, async (req, reply) => {
    requirePermission(req.user, 'users.manage');
    const b = userBody.parse(req.body);
    const { rows } = await pool.query(
      'INSERT INTO users (username, display_name, password_hash, role, permissions) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [b.username, b.displayName, await hashPassword(b.password), b.role, b.permissions ? normalizeGrants(b.permissions) : null],
    );
    return reply.status(201).send({ user: await loadUser(pool, rows[0].id) });
  });

  app.put('/users/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'users.manage');
    const { id } = idParam.parse(req.params);
    const b = z.object({
      username: userBody.shape.username.optional(),
      displayName: z.string().trim().min(1).max(80).optional(),
      role: z.enum(['admin', 'caissier']).optional(),
      active: z.boolean().optional(),
      permissions: userBody.shape.permissions,
      password: z.string().min(6, 'Mot de passe : 6 caractères minimum').max(128).optional(),
    }).parse(req.body);
    if (id === req.user.id && (b.active === false || b.role === 'caissier')) {
      throw new ApiError('VALIDATION', 'Vous ne pouvez pas désactiver ou rétrograder votre propre compte.');
    }
    const passwordHash = b.password ? await hashPassword(b.password) : null;
    const user = await withTransaction(pool, async (c) => {
      const { rows: [cur] } = await c.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
      if (!cur) throw new ApiError('NOT_FOUND', 'Utilisateur introuvable.');
      const roleChanged = b.role !== undefined && b.role !== cur.role;
      const deactivated = b.active === false && cur.active;
      if (cur.role === 'admin' && cur.active && (deactivated || (roleChanged && b.role === 'caissier'))) await assertOtherActiveAdmin(c, id);
      const grants = b.permissions ? normalizeGrants(b.permissions) : null;
      const grantsChanged = b.permissions !== undefined && JSON.stringify(grants) !== JSON.stringify(cur.permissions);
      // Mot de passe, rôle, autorisations ou désactivation : le jeton et les sessions ouvertes de ce compte deviennent invalides.
      const revoke = !!passwordHash || roleChanged || grantsChanged || deactivated;
      await c.query(
        `UPDATE users SET username = coalesce($1, username), display_name = coalesce($2, display_name), role = coalesce($3, role),
           active = coalesce($4, active), password_hash = coalesce($5, password_hash), token_version = token_version + $6,
           permissions = CASE WHEN $8::boolean THEN $9::text[] ELSE permissions END
         WHERE id = $7`,
        [b.username ?? null, b.displayName ?? null, b.role ?? null, b.active ?? null, passwordHash, revoke ? 1 : 0, id, b.permissions !== undefined, grants],
      );
      if (b.displayName) await c.query('UPDATE employees SET name = $1 WHERE user_id = $2', [b.displayName, id]);
      if (revoke) await endUserSessions(c, id, 'compte_modifie');
      return loadUser(c, id);
    });
    return { user };
  });

  // Suppression définitive, réservée aux comptes sans historique (ventes, caisse, stock) : sinon, désactiver.
  app.delete('/users/:id', { onRequest: auth }, async (req) => {
    requirePermission(req.user, 'users.manage');
    const { id } = idParam.parse(req.params);
    if (id === req.user.id) throw new ApiError('VALIDATION', 'Vous ne pouvez pas supprimer votre propre compte.');
    return withTransaction(pool, async (c) => {
      const { rows: [cur] } = await c.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
      if (!cur) throw new ApiError('NOT_FOUND', 'Utilisateur introuvable.');
      if (cur.role === 'admin' && cur.active) await assertOtherActiveAdmin(c, id);
      const { rows: [h] } = await c.query(
        `SELECT (SELECT count(*) FROM sales WHERE cashier_id = $1)
              + (SELECT count(*) FROM stock_movements WHERE user_id = $1)
              + (SELECT count(*) FROM cash_sessions WHERE opened_by = $1 OR closed_by = $1)
              + (SELECT count(*) FROM sale_returns WHERE user_id = $1)
              + (SELECT count(*) FROM cash_movements WHERE user_id = $1) AS n`,
        [id],
      );
      if (Number(h.n) > 0) {
        throw new ApiError('CONFLICT', `${cur.display_name} a déjà un historique (ventes, caisse ou stock) : désactivez le compte au lieu de le supprimer.`);
      }
      await c.query('DELETE FROM users WHERE id = $1', [id]);
      return { ok: true };
    });
  });

  return app;
}
