import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CashSession, ClubCustomer, ClubLookup, ClubReward, Product, Sale } from '@jarmonie/shared';
import { messagingFromEnv, readyChannels, smsText } from '../src/messaging.js';
import { api, LOCAL, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());
const inDays = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!LOCAL && !TEST_URL)('Club Jar’Monie et retours', () => {
  let ctx: TestCtx;
  let product: Product; // 10,000 TND
  let phone = 20_000_000;
  const admin = () => api(ctx, 'admin');
  const till = () => api(ctx, 'caissier');

  beforeAll(async () => {
    ctx = await setup();
    product = (await admin().post('/products', { sku: 'CLUB', name: 'Coffret', price: 10_000, initialStock: 5000 })).json().product;
    await till().post('/cash/open', { openingFloat: 0 });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  const join = async (extra: object = {}): Promise<ClubCustomer> => {
    const r = await till().post('/club/customers', { firstName: 'Sarra', phone: String(++phone), ...extra });
    expect(r.statusCode).toBe(201);
    return r.json().found.customer;
  };
  /** Vend pour `dt` dinars (multiple de 10). */
  const buy = async (customerId: number | null, dt: number, discount: object = { type: 'none' }, off = 0) => {
    const total = dt * 1000 - off;
    return till().post('/sales', {
      idempotencyKey: uuid(), lines: [{ productId: product.id, quantity: dt / 10 }], discount, payment: { method: 'especes', cashReceived: total }, expectedTotal: total, customerId,
    });
  };
  const giveBack = (sale: Sale, quantity: number, refund: number, extra: object = {}) => admin().post(`/sales/${sale.id}/returns`, {
    idempotencyKey: uuid(), lines: [{ lineId: sale.lines[0]!.id, quantity }], method: 'especes', restock: true, reason: 'Article rendu', expectedRefund: refund, ...extra,
  });
  const look = async (c: ClubCustomer): Promise<ClubLookup> => (await till().post('/club/lookup', { phone: c.phone })).json().found;
  const rewardsOf = async (c: ClubCustomer): Promise<ClubReward[]> => (await admin().get(`/club/customers/${c.id}`)).json().rewards;

  // ---------- Test demandé avant la mise en service ----------
  it('mise en service : palier de 300 DT atteint après un retour, signalé une seule fois, validé, sans aucune campagne', async () => {
    const c = await join({ firstName: 'Amel' });
    expect(c.channels).toEqual([]);

    const first: Sale = (await buy(c.id, 280)).json().sale;
    expect(first.club!.reached).toEqual([]);
    expect((await giveBack(first, 4, 40_000)).statusCode).toBe(201); // 240 DT nets
    // 240 + 50 = 290 DT nets : sans déduire le retour, le palier serait atteint (330).
    expect((await buy(c.id, 50)).json().sale.club.reached).toEqual([]);
    expect(await rewardsOf(c)).toEqual([]);

    // 300 DT nets : signalé sur ce ticket.
    const reach: Sale = (await buy(c.id, 10)).json().sale;
    expect(reach.club!.reached).toEqual(['Palier 300 DT']);
    // Une seule fois : les tickets suivants ne signalent plus rien.
    expect((await buy(c.id, 400)).json().sale.club.reached).toEqual([]);
    const rewards = await rewardsOf(c);
    expect(rewards).toHaveLength(1);
    expect(rewards[0]).toMatchObject({ status: 'signalee', net: 300_000, ticketNumber: reach.ticketNumber });

    // Le caissier ne peut ni valider ni utiliser avant le responsable.
    const id = rewards[0]!.id;
    expect((await till().put(`/club/rewards/${id}`, { kind: 'cadeau', label: 'Pot de miel' })).statusCode).toBe(403);
    expect((await till().post(`/club/rewards/${id}/use`, {})).statusCode).toBe(409);
    expect((await admin().put(`/club/rewards/${id}`, { kind: 'cadeau', label: 'Pot de miel' })).json().reward).toMatchObject({ status: 'validee', decidedBy: 'Admin Test' });

    // Il refuse les messages : absent de toute campagne.
    const g = (await admin().post('/club/campaigns', { name: 'Offre', occasion: 'offre', channels: ['whatsapp', 'sms', 'email'], subject: 'Offre', body: 'Bonjour {prenom}', sendOn: today() })).json().campaign;
    const { audience } = (await admin().get(`/club/campaigns/${g.id}/audience`)).json();
    expect(audience.some((x: { customerId: number }) => x.customerId === c.id)).toBe(false);
    expect((await admin().post(`/club/campaigns/${g.id}/validate`, { customerIds: [c.id] })).statusCode).toBe(400);

    // … mais il garde sa récompense, utilisable une seule fois.
    expect((await look(c)).rewards[0]).toMatchObject({ status: 'validee', label: 'Pot de miel' });
    expect((await till().post(`/club/rewards/${id}/propose`, {})).json().reward).toMatchObject({ status: 'proposee', proposedBy: 'Caissier Test' });
    expect((await till().post(`/club/rewards/${id}/use`, {})).json().reward).toMatchObject({ status: 'utilisee', usedBy: 'Caissier Test' });
    expect((await till().post(`/club/rewards/${id}/use`, {})).statusCode).toBe(409);
    expect((await buy(c.id, 300)).json().sale.club.reached).toEqual([]);
    expect((await look(c)).customer).toMatchObject({ net: 1_000_000, visits: 5, rewardsUsed: 1 });
  });

  // ---------- Fiches ----------
  describe('fiches', () => {
    it('achat sans fiche : aucune donnée de client', async () => {
      const r = await buy(null, 10);
      expect(r.statusCode).toBe(201);
      expect(r.json().sale.club).toBeNull();
    });

    it('retrouvée par numéro, quelle que soit l’écriture ; numéro unique ; champs facultatifs vides', async () => {
      const c = await join({ firstName: 'Karim' });
      const n = c.phone.slice(4);
      expect(c).toMatchObject({ email: null, area: null, birthDay: null, birthMonth: null, deliveryAddress: null, channels: [], net: 0, visits: 0, lastVisitAt: null });
      for (const form of [n, `${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`, `+216${n}`, `00216 ${n}`]) {
        expect((await till().post('/club/lookup', { phone: form })).json().found.customer.id).toBe(c.id);
      }
      expect((await till().post('/club/lookup', { phone: '99999999' })).json().found).toBeNull();
      expect((await till().post('/club/lookup', { phone: '123' })).statusCode).toBe(400);
      expect((await till().post('/club/customers', { firstName: 'Autre', phone: n })).json().error.message).toMatch(/déjà une fiche/);
    });

    it('anniversaire : jour et mois ensemble, date réelle, jamais d’année', async () => {
      const bad = async (b: object) => (await till().post('/club/customers', { firstName: 'X', phone: String(++phone), ...b })).statusCode;
      expect(await bad({ birthDay: 12 })).toBe(400);
      expect(await bad({ birthDay: 31, birthMonth: 4 })).toBe(400);
      expect(await bad({ channels: ['email'] })).toBe(400); // accord par email sans adresse
      expect(await join({ birthDay: 29, birthMonth: 2 })).toMatchObject({ birthDay: 29, birthMonth: 2 });
      const { rows } = await ctx.pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'customers' AND column_name ~ 'year|annee|relig'`);
      expect(rows).toEqual([]);
    });

    it('liste, détail, exports et réglages : responsable uniquement', async () => {
      const c = await join();
      expect((await till().post('/club/search', {})).statusCode).toBe(403);
      for (const url of [`/club/customers/${c.id}`, '/club/summary', '/club/home', '/club/rewards', '/club/tiers', '/club/settings', '/club/campaigns', '/club/birthdays']) {
        expect((await till().get(url)).statusCode, url).toBe(403);
      }
      expect((await till().del(`/club/customers/${c.id}`)).statusCode).toBe(403);
      expect((await till().post(`/club/customers/${c.id}/points`, { points: 100, note: 'x' })).statusCode).toBe(403);
      const found = (await admin().post('/club/search', { q: c.phone.slice(4) })).json();
      expect(found.customers.map((x: ClubCustomer) => x.id)).toEqual([c.id]);
    });

    it('un caissier ne modifie une fiche que s’il connaît son numéro', async () => {
      const c = await join();
      expect((await till().put(`/club/customers/${c.id}`, { firstName: 'Z', phone: '98000000' })).statusCode).toBe(403);
      expect((await till().put(`/club/customers/${c.id}`, { firstName: 'Salma', phone: c.phone, area: 'La Marsa' })).json().found.customer).toMatchObject({ firstName: 'Salma', area: 'La Marsa' });
      expect((await admin().put(`/club/customers/${c.id}`, { firstName: 'Salma', phone: '+33612345678' })).json().found.customer.phone).toBe('+33612345678');
    });

    it('fiche effacée : données personnelles supprimées, ventes conservées', async () => {
      const c = await join({ firstName: 'Nour', email: 'nour@example.com', channels: ['email'] });
      const sale: Sale = (await buy(c.id, 20)).json().sale;
      expect((await admin().del(`/club/customers/${c.id}`)).statusCode).toBe(200);
      expect(await look(c)).toBeNull();
      const { rows } = await ctx.pool.query('SELECT * FROM customers WHERE id = $1', [c.id]);
      expect(rows[0]).toMatchObject({ phone: null, email: null, first_name: 'Client effacé', channels: [] });
      expect((await admin().get(`/sales/${sale.id}`)).json().sale.total).toBe(20_000);
      expect((await buy(c.id, 10)).statusCode).toBe(404);
      expect((await giveBack(sale, 1, 10_000)).statusCode).toBe(201); // un retour reste possible
    });
  });

  // ---------- Retours ----------
  describe('retours', () => {
    it('remboursement partiel puis total : exactement le montant payé, stock et caisse à jour', async () => {
      const cash = async (): Promise<CashSession> => (await till().get('/cash/current')).json().session;
      const stock = async () => (await admin().get('/products')).json().products.find((p: Product) => p.id === product.id).stock;
      const before = { cash: await cash(), stock: await stock() };
      // 30,000 − 10 % = 27,000
      const sale: Sale = (await buy(null, 30, { type: 'percent', value: 10 }, 3000)).json().sale;
      const one: Sale = (await giveBack(sale, 1, 9_000)).json().sale;
      expect(one).toMatchObject({ refunded: 9_000, returnedValue: 10_000 });
      expect(one.returns[0]).toMatchObject({ amount: 9_000, restocked: true, lines: [{ name: 'Coffret', quantity: 1 }] });
      expect((await giveBack(sale, 3, 18_000)).statusCode).toBe(409); // plus que 2
      expect((await giveBack(sale, 2, 20_000)).json().error.code).toBe('TOTAL_MISMATCH');
      expect((await giveBack(sale, 2, 18_000, { restock: false })).json().sale.refunded).toBe(27_000);
      expect((await giveBack(sale, 1, 0)).statusCode).toBe(409);
      expect(await stock()).toBe(before.stock - 2); // le second retour n'est pas remis en stock
      const after = await cash();
      expect(after).toMatchObject({ refundsCount: before.cash.refundsCount + 2, cashRefunds: before.cash.cashRefunds + 27_000, expectedCash: before.cash.expectedCash });
      const report = (await admin().get(`/reports/revenue?from=${today()}&to=${today()}`)).json().report;
      expect(report.summary.refunds).toBe(after.cashRefunds + after.cardRefunds);
    });

    it('même clé : un seul remboursement ; un caissier sans autorisation est refusé', async () => {
      const sale: Sale = (await buy(null, 20)).json().sale;
      const key = { idempotencyKey: uuid() };
      expect((await giveBack(sale, 1, 10_000, key)).statusCode).toBe(201);
      expect((await giveBack(sale, 1, 10_000, key)).json().sale.refunded).toBe(10_000);
      expect((await giveBack(sale, 1, 10_000, { ...key, restock: false })).json().error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect((await till().post(`/sales/${sale.id}/returns`, { idempotencyKey: uuid(), lines: [{ lineId: sale.lines[0]!.id, quantity: 1 }], method: 'especes', restock: true, reason: 'x', expectedRefund: 10_000 })).statusCode).toBe(403);
    });

    it('stock des matières premières : rendu s’il est prélevé à la vente, gardé avec l’article sinon', async () => {
      const cat = (await admin().post('/categories', { name: 'Miel vrac', unit: 'g', stock: 10_000 })).json().category;
      const make = async (sku: string, extra: object) => (await admin().post('/products', { sku, name: sku, price: 10_000, categories: [{ categoryId: cat.id, quantity: 100 }], ...extra })).json().product as Product;
      const onSale = await make('PREP', { trackStock: false });
      const onStock = await make('POT', { initialStock: 10, drawOnStock: true });
      const left = async () => (await admin().get('/categories')).json().categories.find((k: { id: number }) => k.id === cat.id).stock;
      const start = await left();
      for (const p of [onSale, onStock]) {
        const sale: Sale = (await till().post('/sales', { idempotencyKey: uuid(), lines: [{ productId: p.id, quantity: 3 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 30_000 })).json().sale;
        expect((await giveBack(sale, 2, 20_000)).statusCode).toBe(201);
      }
      expect(await left()).toBe(start - 100); // un seul PREP consommé
      const { rows } = await ctx.pool.query('SELECT p.stock, pc.drawn FROM products p JOIN product_categories pc ON pc.product_id = p.id WHERE p.id = $1', [onStock.id]);
      expect(rows[0]).toEqual({ stock: 9, drawn: 900 });
    });
  });

  // ---------- Points ----------
  describe('points', () => {
    const points = (value: number) => ({ type: 'points', value });

    it('100 DT nets = 3 DT de remise, retours déduits', async () => {
      const c = await join();
      const sale: Sale = (await buy(c.id, 210)).json().sale;
      expect(sale.club).toMatchObject({ earned: 210, points: 210 });
      expect((await buy(c.id, 10, points(9_000), 9_000)).statusCode).toBe(403); // 3 tranches demandées, 2 disponibles
      expect((await buy(null, 10, points(3_000), 3_000)).statusCode).toBe(400);
      const used: Sale = (await buy(c.id, 10, points(3_000), 3_000)).json().sale;
      expect(used).toMatchObject({ discount: 3_000, total: 7_000, discountLabel: 'Club : 100 points', club: { earned: 7, points: 117 } });
      await giveBack(sale, 2, 20_000);
      expect((await look(c)).customer.balance).toBe(97_000);
      expect((await buy(c.id, 10, points(3_000), 3_000)).statusCode).toBe(403);
      // Ticket réimprimé : mêmes points qu'au moment de la vente.
      expect((await admin().get(`/sales/${used.id}`)).json().sale.club).toMatchObject({ earned: 7, points: 117 });
    });

    it('ticket entièrement retourné : les points utilisés sont rendus', async () => {
      const c = await join();
      await buy(c.id, 100);
      const sale: Sale = (await buy(c.id, 20, points(3_000), 3_000)).json().sale;
      expect((await look(c)).customer.balance).toBe(17_000);
      await giveBack(sale, 2, 17_000);
      expect((await look(c)).customer).toMatchObject({ balance: 100_000, visits: 1, net: 100_000 });
    });

    it('deux caisses utilisent les mêmes points en même temps : une seule remise', async () => {
      const c = await join();
      await buy(c.id, 100);
      const r = await Promise.all([1, 2, 3].map(() => buy(c.id, 10, points(3_000), 3_000)));
      expect(r.filter((x) => x.statusCode === 201)).toHaveLength(1);
    });

    it('correction par le responsable, tracée, jamais sous zéro', async () => {
      const c = await join();
      const r = (await admin().post(`/club/customers/${c.id}/points`, { points: 150, note: 'Ancienne carte papier' })).json();
      expect(r.customer.balance).toBe(150_000);
      expect(r.points[0]).toMatchObject({ kind: 'ajustement', note: 'Ancienne carte papier', userName: 'Admin Test' });
      expect((await admin().post(`/club/customers/${c.id}/points`, { points: -151, note: 'x' })).statusCode).toBe(400);
    });
  });

  // ---------- Paliers ----------
  describe('paliers', () => {
    it('retour avant validation : signalement retiré, puis de nouveau possible', async () => {
      const c = await join();
      const sale: Sale = (await buy(c.id, 300)).json().sale;
      expect(sale.club!.reached).toHaveLength(1);
      await giveBack(sale, 1, 10_000);
      expect((await rewardsOf(c)).map((r) => r.status)).toEqual(['annulee']);
      expect((await buy(c.id, 10)).json().sale.club.reached).toHaveLength(1);
      expect((await rewardsOf(c)).map((r) => r.status)).toEqual(['signalee', 'annulee']);
    });

    it('retour après validation : récompense gardée mais marquée à vérifier', async () => {
      const c = await join();
      const sale: Sale = (await buy(c.id, 300)).json().sale;
      const [r] = await rewardsOf(c);
      await admin().put(`/club/rewards/${r!.id}`, { kind: 'montant', label: 'Bon de 15 DT', value: 15_000 });
      await giveBack(sale, 1, 10_000);
      expect((await rewardsOf(c))[0]).toMatchObject({ status: 'validee', underThreshold: true });
      await buy(c.id, 10);
      expect((await rewardsOf(c))[0]).toMatchObject({ status: 'validee', underThreshold: false });
    });

    it('remise de récompense : à l’encaissement, une seule fois, au-delà du plafond caissier', async () => {
      const c = await join();
      await buy(c.id, 300);
      const [r] = await rewardsOf(c);
      const use = (value: number) => buy(c.id, 20, { type: 'reward', rewardId: r!.id, mode: 'pourcentage', value }, 200 * value);
      expect((await use(50)).statusCode).toBe(403); // pas encore validée
      await admin().put(`/club/rewards/${r!.id}`, { kind: 'pourcentage', label: 'Moitié prix', value: 50 });
      expect((await use(60)).statusCode).toBe(403); // valeur inventée par le poste
      const other = await join();
      expect((await buy(other.id, 20, { type: 'reward', rewardId: r!.id, mode: 'pourcentage', value: 50 }, 10_000)).statusCode).toBe(403);
      const both = await Promise.all([use(50), use(50)]);
      expect(both.map((x) => x.statusCode).sort()).toEqual([201, 403]);
      const sale: Sale = both.find((x) => x.statusCode === 201)!.json().sale;
      expect((await rewardsOf(c))[0]).toMatchObject({ status: 'utilisee', usedTicket: sale.ticketNumber });
      // Ticket entièrement retourné : la récompense redevient disponible.
      await giveBack(sale, 2, 10_000);
      expect((await rewardsOf(c))[0]).toMatchObject({ status: 'validee', usedTicket: null });
    });

    it('hors des 90 jours : les anciens achats ne comptent plus', async () => {
      const c = await join();
      const old: Sale = (await buy(c.id, 290)).json().sale;
      await ctx.pool.query(`UPDATE sales SET created_at = now() - interval '91 days' WHERE id = $1`, [old.id]);
      expect((await buy(c.id, 20)).json().sale.club.reached).toEqual([]);
      expect((await look(c)).customer.net).toBe(310_000); // le cumul total, lui, garde tout
    });

    it('palier renouvelable : seuls les nouveaux achats comptent ; annulation tracée', async () => {
      const t = (await admin().post('/club/tiers', { name: 'Palier 100 DT', threshold: 100_000, days: 30, repeatable: true })).json().tiers.find((x: { name: string }) => x.name === 'Palier 100 DT');
      const c = await join();
      expect((await buy(c.id, 190)).json().sale.club.reached).toEqual(['Palier 100 DT']);
      expect((await buy(c.id, 90)).json().sale.club.reached).toEqual([]);
      expect((await buy(c.id, 10)).json().sale.club.reached).toEqual(['Palier 100 DT']);
      const [r] = await rewardsOf(c);
      expect((await admin().post(`/club/rewards/${r!.id}/cancel`, { reason: 'Déjà servi' })).json().reward).toMatchObject({ status: 'annulee', cancelReason: 'Déjà servi', cancelledBy: 'Admin Test' });
      expect((await admin().del(`/club/tiers/${t.id}`)).statusCode).toBe(409);
      expect((await admin().put(`/club/tiers/${t.id}`, { ...t, active: false })).statusCode).toBe(200);
    });

    it('deux caisses font atteindre le palier en même temps : un seul signalement', async () => {
      const c = await join();
      await buy(c.id, 290);
      await Promise.all([1, 2, 3, 4].map(() => buy(c.id, 10)));
      expect(await rewardsOf(c)).toHaveLength(1);
    });
  });

  // ---------- Accords et messages ----------
  describe('accords et messages', () => {
    const campaign = async (extra: object = {}) => (await admin().post('/club/campaigns', {
      name: 'Aïd', occasion: 'aid', channels: ['whatsapp', 'sms'], body: 'Bonjour {prenom}, à bientôt chez {boutique}.', sendOn: today(), ...extra,
    })).json().campaign;

    it('chaque accord et chaque retrait laisse une trace', async () => {
      const c = await join({ channels: ['sms', 'whatsapp'] });
      await till().put(`/club/customers/${c.id}`, { firstName: 'Sarra', phone: c.phone, channels: ['sms'] });
      const { consents } = (await admin().get(`/club/customers/${c.id}`)).json();
      expect(consents.map((x: any) => [x.channel, x.granted, x.userName])).toEqual([['whatsapp', false, 'Caissier Test'], ['sms', true, 'Caissier Test'], ['whatsapp', true, 'Caissier Test']]);
      expect(consents[1].wording).toMatch(/J’accepte.*par SMS/);
    });

    it('campagne : aperçu, destinataires validés, désinscrits exclus, un seul message par client', async () => {
      const [a, b, d] = [await join({ firstName: 'Ali', channels: ['whatsapp', 'sms'] }), await join({ firstName: 'Bochra', channels: ['sms'] }), await join({ firstName: 'Dorra', channels: ['whatsapp'] })];
      const mail = await join({ firstName: 'Emna', email: 'emna@example.com', channels: ['email'] });
      const g = await campaign();
      const { audience } = (await admin().get(`/club/campaigns/${g.id}/audience`)).json();
      expect(audience.find((x: any) => x.customerId === a.id)).toMatchObject({ channel: 'whatsapp', text: 'Bonjour Ali, à bientôt chez Jar\'Monie.\n\nPour ne plus recevoir nos messages, dites-le-nous en boutique.' });
      expect(audience.some((x: any) => x.customerId === mail.id)).toBe(false);

      const v = (await admin().post(`/club/campaigns/${g.id}/validate`, { customerIds: [a.id, b.id, d.id, mail.id] })).json().campaign;
      expect(v).toMatchObject({ status: 'validee', counts: { prevu: 3 } });
      expect((await admin().get('/club/summary')).json().campaignsDue).toBe(1);

      // Désinscription après validation, depuis la caisse et par numéro ; points et récompenses intacts.
      await buy(b.id, 300);
      const out = (await till().post('/club/unsubscribe', { phone: b.phone })).json();
      expect(out).toMatchObject({ changed: true, found: { customer: { channels: [], balance: 300_000 }, rewards: [{ status: 'signalee' }] } });
      // Ali retire seulement WhatsApp : son message passera par SMS.
      await till().put(`/club/customers/${a.id}`, { firstName: 'Ali', phone: a.phone, channels: ['sms'] });
      const { messages } = (await admin().get(`/club/campaigns/${g.id}/messages`)).json();
      expect(messages.map((m: any) => [m.firstName, m.channel, m.status])).toEqual([['Ali', 'sms', 'prevu'], ['Bochra', 'sms', 'desinscrit'], ['Dorra', 'whatsapp', 'prevu']]);
      expect((await admin().post(`/club/messages/${messages[1].id}/open`, {})).statusCode).toBe(409);

      const open = (await admin().post(`/club/messages/${messages[0].id}/open`, {})).json().message;
      expect(open).toMatchObject({ channel: 'sms', address: a.phone });
      expect((await admin().post(`/club/messages/${messages[0].id}/mark`, { status: 'envoye' })).statusCode).toBe(200);
      expect((await admin().post(`/club/messages/${messages[0].id}/open`, {})).statusCode).toBe(409); // jamais deux fois
      expect((await admin().put(`/club/campaigns/${g.id}`, { ...g, body: 'Autre' })).statusCode).toBe(409);
      await admin().post(`/club/messages/${messages[2].id}/mark`, { status: 'ignore' });
      expect((await admin().get('/club/campaigns')).json().campaigns.find((x: any) => x.id === g.id)).toMatchObject({ status: 'terminee', counts: { prevu: 0, envoye: 1, ignore: 1, desinscrit: 1 } });
    });

    it('date choisie : rien ne part avant ; modifier annule la validation', async () => {
      const c = await join({ channels: ['sms'] });
      expect((await admin().post('/club/campaigns', { name: 'x', occasion: 'offre', channels: ['sms'], body: 'x', sendOn: inDays(-1) })).statusCode).toBe(400);
      expect((await admin().post('/club/campaigns', { name: 'x', occasion: 'offre', channels: ['email'], body: 'x', sendOn: today() })).statusCode).toBe(400); // sans objet
      const g = await campaign({ sendOn: inDays(10) });
      await admin().post(`/club/campaigns/${g.id}/validate`, { customerIds: [c.id] });
      const [m] = (await admin().get(`/club/campaigns/${g.id}/messages`)).json().messages;
      expect((await admin().post(`/club/messages/${m.id}/open`, {})).json().error.message).toMatch(/plus tard/);
      expect((await admin().put(`/club/campaigns/${g.id}`, { ...g, body: 'Nouveau texte' })).json().campaign).toMatchObject({ status: 'brouillon', counts: { prevu: 0 } });
      expect((await admin().del(`/club/campaigns/${g.id}`)).statusCode).toBe(200);
    });

    it('anniversaire : préparé d’après le jour et le mois, un seul par an, jamais sans accord', async () => {
      const [, m, d] = today().split('-').map(Number) as [number, number, number];
      const birth = { birthDay: d, birthMonth: m };
      const yes = await join({ firstName: 'Yasmine', channels: ['whatsapp'], ...birth });
      const no = await join({ firstName: 'Zied', ...birth });
      const { birthdays } = (await admin().get('/club/birthdays?days=0')).json();
      expect(birthdays.find((x: any) => x.customerId === yes.id)).toMatchObject({ inDays: 0, channel: 'whatsapp', status: null, text: expect.stringMatching(/^Joyeux anniversaire Yasmine !/) });
      expect(birthdays.find((x: any) => x.customerId === no.id)).toMatchObject({ channel: null });
      const home = (await admin().get('/club/home')).json();
      expect(home).toMatchObject({ settings: { pointsBlock: 100_000, pointsValue: 3_000 }, tiers: [expect.objectContaining({ threshold: 300_000 })] });
      expect(home.birthdays.map((x: any) => x.customerId)).toContain(yes.id);
      expect(home.birthdays.map((x: any) => x.customerId)).not.toContain(no.id);
      expect((await admin().post(`/club/birthdays/${no.id}/send`, {})).statusCode).toBe(409);
      // Aucun compte d'envoi : le message reste à envoyer soi-même.
      const { result } = (await admin().post(`/club/birthdays/${yes.id}/send`, {})).json();
      expect(result).toMatchObject({ status: 'manual', message: { channel: 'whatsapp', address: yes.phone } });
      expect((await admin().post(`/club/birthdays/${yes.id}/send`, {})).json().result.message.id).toBe(result.message.id);
      expect((await admin().get('/club/summary')).json().todo).toContainEqual(expect.objectContaining({ key: `b${yes.id}`, kind: 'anniversaire' }));
      await admin().post(`/club/messages/${result.message.id}/mark`, { status: 'envoye' });
      expect((await admin().post(`/club/birthdays/${yes.id}/send`, {})).statusCode).toBe(409);
      expect((await admin().get('/club/summary')).json().birthdaysToday).toBe(0);
    });
  });

  describe('points retirés avec un cadeau', () => {
    const gift = async (c: ClubCustomer, body: object) => {
      const [r] = await rewardsOf(c);
      await admin().put(`/club/rewards/${r!.id}`, body);
      return r!.id;
    };
    it('produit offert : 300 points retirés, une seule fois, visible dans la fiche', async () => {
      const c = await join();
      await buy(c.id, 320);
      const id = await gift(c, { kind: 'cadeau', label: 'Pot de miel' });
      expect((await look(c)).customer.balance).toBe(320_000); // choisi, mais pas encore donné
      const r = await Promise.all([1, 2].map(() => till().post(`/club/rewards/${id}/use`, {})));
      expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409]);
      expect(r.find((x) => x.statusCode === 200)!.json().pointsTaken).toBe(300);
      expect((await look(c)).customer.balance).toBe(20_000);
      expect((await admin().get(`/club/customers/${c.id}`)).json().points[0]).toMatchObject({ kind: 'remise', delta: -300_000, note: 'Cadeau : Pot de miel' });
    });
    it('points déjà utilisés en partie : jamais de solde négatif', async () => {
      const c = await join();
      await buy(c.id, 300);
      await buy(c.id, 10, { type: 'points', value: 6_000 }, 6_000);
      const id = await gift(c, { kind: 'cadeau', label: 'Pot de miel' });
      expect((await till().post(`/club/rewards/${id}/use`, {})).json().pointsTaken).toBe(104);
      expect((await look(c)).customer.balance).toBe(0);
    });
    it('remise à l’encaissement : points retirés, rendus si tout le ticket est retourné', async () => {
      const c = await join();
      await buy(c.id, 300);
      const id = await gift(c, { kind: 'montant', label: 'Cadeau fidélité', value: 15_000 });
      const sale: Sale = (await buy(c.id, 50, { type: 'reward', rewardId: id, mode: 'montant', value: 15_000 }, 15_000)).json().sale;
      expect(sale.club).toMatchObject({ earned: 35, points: 35 });
      await giveBack(sale, 5, 35_000);
      expect((await look(c)).customer.balance).toBe(300_000);
    });
  });

  // ---------- Envoi automatique : les services sont simulés, aucun vrai message ne part ----------
  describe('envoi automatique', () => {
    type Call = { url: string; headers: Record<string, string>; body: any };
    let calls: Call[] = [];
    let answer: (c: Call) => Response | Promise<Response>;
    const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
    const good = (c: Call) => (c.url.includes('brevo') ? json(201, { messageId: 1 }) : json(200, { ok: true }));
    const accounts = { gmailScript: 'https://script.google.com/macros/s/SECRET/exec', brevoKey: 'CLE-SECRETE', smsSender: 'JarMonie' };
    const send = async (id: number, body: object = {}) => admin().post(`/club/messages/${id}/send`, body);
    /** Campagne validée pour ces clients ; renvoie les messages prêts à partir. */
    const ready = async (ids: number[], channels = ['whatsapp', 'sms', 'email']) => {
      const { campaign } = (await admin().post('/club/campaigns', { name: 'Offre', occasion: 'offre', channels, subject: 'Nos offres', body: 'Bonjour {prenom}, venez goûter l’huile d’olive.\nÀ bientôt !', sendOn: today() })).json();
      await admin().post(`/club/campaigns/${campaign.id}/validate`, { customerIds: ids });
      const messages = async () => (await admin().get(`/club/campaigns/${campaign.id}/messages`)).json();
      return { id: campaign.id, messages, first: (await messages()).messages[0].id as number };
    };

    beforeAll(() => {
      answer = good;
      ctx.messaging.config = accounts;
      vi.stubGlobal('fetch', async (url: string, init: any) => {
        const c = { url: String(url), headers: init.headers, body: init.body && JSON.parse(init.body) };
        calls.push(c);
        return answer(c);
      });
    });
    afterAll(() => { vi.unstubAllGlobals(); });

    it('comptes : jamais visibles, essai réservé au responsable', async () => {
      expect((await till().get('/club/messaging')).statusCode).toBe(403);
      expect((await till().post('/club/messaging/test', { channel: 'sms', to: '20123456' })).statusCode).toBe(403);
      const r = await admin().get('/club/messaging');
      expect(r.json()).toEqual({ ready: { whatsapp: false, sms: true, email: true } });
      calls = [];
      expect((await admin().post('/club/messaging/test', { channel: 'email', to: 'moi@example.com' })).statusCode).toBe(200);
      expect(calls[0]!.url).toBe(accounts.gmailScript);
      expect((await admin().post('/club/messaging/test', { channel: 'whatsapp', to: '20123456' })).statusCode).toBe(409);
      expect((await admin().post('/club/messaging/test', { channel: 'sms', to: '12' })).statusCode).toBe(400);
      answer = () => json(401, { message: 'Unauthorized' });
      expect((await admin().post('/club/messaging/test', { channel: 'sms', to: '20123456' })).json().error.message).toMatch(/refuse la clé/);
      // Essai SMS : un seul envoi, transactionnel, vers un numéro tunisien.
      const trySms = async (to: string) => admin().post('/club/messaging/test', { channel: 'sms', to });
      answer = good;
      calls = [];
      for (const to of ['+216 20 123 456', '20123456', '0021620123456']) expect((await trySms(to)).statusCode).toBe(200);
      expect(calls).toHaveLength(3);
      for (const c of calls) expect(c).toMatchObject({ url: 'https://api.brevo.com/v3/transactionalSMS/send', headers: { 'api-key': 'CLE-SECRETE' }, body: { sender: 'JarMonie', recipient: '21620123456', type: 'transactional', unicodeEnabled: false } });
      calls = [];
      expect((await trySms('+33612345678')).json().error.message).toMatch(/tunisiens/);
      expect(calls).toHaveLength(0);
      for (const [status, body, text] of [
        [402, { message: 'x' }, /Crédit SMS/], [400, { code: 'not_enough_credits', message: 'x' }, /Crédit SMS/], [400, { code: 'invalid_parameter', message: 'Invalid sender name' }, /expéditeur/],
        [400, { code: 'account_under_validation', message: 'x' }, /activé/], [401, { message: 'unrecognised IP address 1.2.3.4' }, /Adresses IP/],
      ] as const) { answer = () => json(status, body); expect((await trySms('20123456')).json().error.message).toMatch(text); }
      const tryEmail = async () => (await admin().post('/club/messaging/test', { channel: 'email', to: 'moi@example.com' })).json().error.message;
      answer = () => json(200, { ok: false, code: 'limit' });
      expect(await tryEmail()).toMatch(/100 emails par jour/);
      answer = () => new Response('<html>Connexion</html>', { status: 200 }); // page web : script non exécuté, jamais compté comme envoyé
      expect(await tryEmail()).toMatch(/Tout le monde/);
      answer = () => new Response('', { status: 404 });
      expect(await tryEmail()).toMatch(/introuvable/);
      answer = good;
      const env = messagingFromEnv({ GMAIL_SCRIPT_URL: ' https://script.google.com/macros/s/SECRET/exec ' });
      expect(env).toEqual({ gmailScript: 'https://script.google.com/macros/s/SECRET/exec', brevoKey: '', smsSender: '' });
      expect(readyChannels(env)).toEqual({ whatsapp: false, sms: false, email: true });
      for (const bad of ['https://script.google.com/macros/s/SECRET/dev', 'https://example.com/macros/s/SECRET/exec', 'SECRET']) expect(readyChannels({ ...env, gmailScript: bad }).email).toBe(false);
    });

    it('SMS désactivé tant que la clé et le nom d’expéditeur ne sont pas valides', async () => {
      const sms = (brevoKey: string, smsSender: string) => readyChannels(messagingFromEnv({ BREVO_API_KEY: brevoKey, BREVO_SMS_SENDER: smsSender })).sms;
      expect(sms('cle', 'JarMonie')).toBe(true);
      for (const [k, s] of [['', ''], ['cle', ''], ['', 'JarMonie'], ['cle', "Jar'Monie"], ['cle', 'Jar Monie'], ['cle', 'BoutiqueJarMonie'], ['cle', '12345']] as const) expect(sms(k, s)).toBe(false);
      const c = await join({ firstName: 'Kenza', channels: ['sms'] });
      const { first } = await ready([c.id]);
      ctx.messaging.config = { ...accounts, smsSender: '' };
      calls = [];
      expect((await admin().post('/club/messaging/test', { channel: 'sms', to: '20123456' })).statusCode).toBe(409);
      expect((await send(first)).json().result.status).toBe('manual');
      expect(calls).toHaveLength(0);
      ctx.messaging.config = accounts;
    });

    it('script Gmail : envoie, signale la limite et une mauvaise adresse', () => {
      const sent: any[] = [];
      let quota = 100;
      const MailApp = { getRemainingDailyQuota: () => quota, sendEmail: (m: any) => { if (!m.to.includes('@')) throw new Error(`Invalid email: ${m.to}`); sent.push(m); } };
      const ContentService = { MimeType: { JSON: 'json' }, createTextOutput: (t: string) => ({ t, setMimeType() { return this; } }) };
      const code = readFileSync(new URL('../../../docs/gmail-envoi.gs', import.meta.url), 'utf8');
      const doPost = new Function('MailApp', 'ContentService', `${code}; return doPost;`)(MailApp, ContentService);
      const post = (to: string) => JSON.parse(doPost({ postData: { contents: JSON.stringify({ to, name: 'Boutique', subject: 'Aïd', text: 'Bonjour' }) } }).t);
      expect(post('a@example.com')).toEqual({ ok: true });
      expect(sent).toEqual([{ to: 'a@example.com', name: 'Boutique', subject: 'Aïd', body: 'Bonjour' }]);
      expect(post('faux')).toMatchObject({ ok: false, code: 'address' });
      quota = 0;
      expect(post('a@example.com')).toEqual({ ok: false, code: 'limit' });
      expect(sent).toHaveLength(1);
    });

    it('chaque client reçoit le message par son canal, une seule fois', async () => {
      const w = await join({ firstName: 'Wafa', channels: ['whatsapp', 'sms'] });
      const s = await join({ firstName: 'Sami', channels: ['sms'] });
      const e = await join({ firstName: 'Emna', email: 'emna@example.com', channels: ['email'] });
      const g = await ready([w.id, s.id, e.id]);
      const ids = (await g.messages()).messages.map((m: any) => m.id);
      calls = [];
      // Tous en même temps, et deux fois chacun : un seul départ par client, campagne terminée.
      const out = await Promise.all([...ids, ...ids].map((id: number) => send(id)));
      expect(out.filter((r) => r.statusCode === 200 && r.json().result.status === 'envoye')).toHaveLength(3);
      expect(out.filter((r) => r.statusCode === 409)).toHaveLength(3);
      expect(calls).toHaveLength(3);
      expect(calls.some((c) => /whatsapp|facebook/.test(c.url))).toBe(false); // WhatsApp : jamais automatique, SMS à la place
      const by = (part: string) => calls.find((c) => c.url.includes(part))!;
      const sms = calls.filter((c) => c.url.includes('brevo'));
      expect(sms.map((c) => `+${c.body.recipient}`).sort()).toEqual([w.phone, s.phone].sort());
      expect(sms.every((c) => c.body.type === 'marketing')).toBe(true); // offres du Club
      expect(sms[0]!.headers['api-key']).toBe('CLE-SECRETE');
      expect(sms.find((c) => `+${c.body.recipient}` === s.phone)!.body.content).toContain("Bonjour Sami, venez gouter l'huile d'olive.")
      expect(by('script.google').body).toMatchObject({ to: 'emna@example.com', name: 'Jar\'Monie', subject: 'Nos offres', text: expect.stringContaining('Bonjour Emna') });
      const end = await g.messages();
      expect(end.campaign).toMatchObject({ status: 'terminee', counts: { envoye: 3, prevu: 0, echec: 0, envoi: 0 } });
      expect(end.messages[0]).toMatchObject({ sentBy: 'Admin Test', text: expect.stringContaining('dites-le-nous') });
    });

    it('WhatsApp : un autre canal accepté, sinon envoi à la main', async () => {
      const both = await join({ firstName: 'Bilel', channels: ['whatsapp', 'sms'] });
      const only = await join({ firstName: 'Olfa', channels: ['whatsapp'] });
      expect((await send((await ready([both.id])).first)).json().result).toMatchObject({ status: 'envoye', channel: 'sms' });
      calls = [];
      // SMS non voulu par la campagne : jamais utilisé à la place.
      expect((await send((await ready([both.id], ['whatsapp'])).first)).json().result.status).toBe('manual');
      const g = await ready([only.id]);
      expect((await send(g.first)).json().result).toMatchObject({ status: 'manual', message: { channel: 'whatsapp' } });
      expect(calls).toHaveLength(0);
      expect((await g.messages()).messages[0].status).toBe('prevu');
    });

    it('refus : raison claire, signalé, puis renvoyé ; désinscription respectée', async () => {
      const c = await join({ firstName: 'Farah', channels: ['sms'] });
      const g = await ready([c.id]);
      answer = () => json(402, { code: 'not_enough_credits', message: 'Not enough credits' });
      expect((await send(g.first)).json().result).toMatchObject({ status: 'echec', stop: true, error: expect.stringMatching(/Crédit SMS/) });
      expect((await g.messages())).toMatchObject({ campaign: { status: 'validee', counts: { echec: 1 } }, messages: [{ status: 'echec', error: expect.stringMatching(/Crédit SMS/), sentAt: null }] });
      expect((await admin().get('/club/summary')).json().todo).toContainEqual(expect.objectContaining({ key: `f${g.id}`, kind: 'echec' }));
      answer = good;
      expect((await send(g.first)).json().result.status).toBe('envoye');

      const g2 = await ready([c.id]);
      answer = () => json(400, { message: 'Invalid phone number' });
      expect((await send(g2.first)).json().result).toMatchObject({ status: 'echec', stop: false });
      await till().post('/club/unsubscribe', { phone: c.phone });
      answer = good;
      calls = [];
      expect((await send(g2.first)).statusCode).toBe(409);
      expect(calls).toHaveLength(0);
      expect((await g2.messages()).campaign.status).toBe('terminee');
    });

    it('réponse non reçue : jamais renvoyé sans une vérification', async () => {
      const c = await join({ firstName: 'Ines', channels: ['sms'] });
      const g = await ready([c.id]);
      answer = () => { throw new DOMException('délai', 'TimeoutError'); };
      expect((await send(g.first)).json().result).toMatchObject({ status: 'envoi', error: expect.stringMatching(/peut-être parti/) });
      answer = good;
      calls = [];
      expect((await send(g.first)).json().error.message).toMatch(/Vérifiez d’abord/);
      expect(calls).toHaveLength(0);
      expect((await send(g.first, { again: true })).json().result.status).toBe('envoye');
      // Service jamais joint : rien n'est parti, on peut réessayer directement.
      const g2 = await ready([c.id]);
      answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
      expect((await send(g2.first)).json().result).toMatchObject({ status: 'echec', stop: true });
      answer = good;
      expect((await send(g2.first)).json().result.status).toBe('envoye');
    });

    it('anniversaire : un clic suffit, un seul message par an', async () => {
      const [, m, d] = today().split('-').map(Number) as [number, number, number];
      const c = await join({ firstName: 'Nour', email: 'nour@example.com', channels: ['email'], birthDay: d, birthMonth: m });
      calls = [];
      const r = await Promise.all([1, 2].map(() => admin().post(`/club/birthdays/${c.id}/send`, {})));
      expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409]);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.body).toMatchObject({ subject: 'Joyeux anniversaire !', text: expect.stringMatching(/^Joyeux anniversaire Nour/) });
      expect((await till().post(`/club/birthdays/${c.id}/send`, {})).statusCode).toBe(403);
    });

    it('SMS : alphabet simple, sauf si le texte ne le permet pas', () => {
      expect(smsText('Aïd : « thé » à l’œuf, fête… ça')).toBe('Aid : "thé" à l\'oeuf, fete... ca');
      expect(smsText('مرحبا')).toBe('مرحبا');
    });
  });
});
