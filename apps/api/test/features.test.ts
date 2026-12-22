import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CashReport, CashSession, Category, Product, RevenueReport, UserSummary } from '@jarmonie/shared';
import { api, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());

describe.skipIf(!TEST_URL)('Sessions, caisse, matières premières et revenus', () => {
  let ctx: TestCtx;
  let product: Product; // 5,000 TND, stock 50
  let cat: Category;

  beforeAll(async () => {
    ctx = await setup();
    const a = api(ctx, 'admin');
    cat = (await a.post('/categories', { name: 'Confitures', color: 'gold' })).json().category;
    product = (await a.post('/products', { sku: 'JM-053', barcode: '84001053', name: 'Confiture de grenade', variant: '400 g', categoryId: cat.id, price: 5000, initialStock: 50 })).json().product;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  const sell = (who: 'admin' | 'caissier', qty: number, payment: object) =>
    api(ctx, who).post('/sales', {
      idempotencyKey: uuid(), lines: [{ productId: product.id, quantity: qty }], discount: { type: 'none' }, payment, expectedTotal: 5000 * qty,
    });

  // ---------- Sessions de connexion ----------
  describe('sessions de connexion', () => {
    const login = async (username: string) =>
      (await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username, password: 'motdepasse', station: 'CAISSE-01' } })).json();
    const me = (token: string) => ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } });

    it('la connexion ouvre une session serveur ; la déconnexion la ferme réellement', async () => {
      const l = await login('caisse1');
      expect(l.session.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(Date.parse(l.session.expiresAt) - Date.parse(l.session.createdAt)).toBeCloseTo(12 * 3600_000, -4);
      expect((await me(l.token)).json().session.id).toBe(l.session.id);
      const out = await ctx.app.inject({ method: 'POST', url: '/auth/logout', headers: { authorization: `Bearer ${l.token}` } });
      expect(out.statusCode).toBe(200);
      // Le jeton, bien que non expiré, est désormais refusé.
      expect((await me(l.token)).statusCode).toBe(401);
    });

    it('un administrateur voit les sessions ouvertes et peut en fermer une', async () => {
      const l = await login('caisse1');
      const a = api(ctx, 'admin');
      const list = (await a.get('/auth/sessions')).json().sessions;
      const row = list.find((s: { id: string }) => s.id === l.session.id);
      expect(row).toMatchObject({ userName: 'Caissier Test', role: 'caissier', station: 'CAISSE-01', current: false });
      expect(list.some((s: { current: boolean }) => s.current)).toBe(true);
      expect((await a.post(`/auth/sessions/${l.session.id}/revoke`, {})).statusCode).toBe(200);
      expect((await me(l.token)).statusCode).toBe(401);
    });

    it('un caissier ne peut pas gérer les sessions', async () => {
      expect((await api(ctx, 'caissier').get('/auth/sessions')).statusCode).toBe(403);
    });

    it('changer le mot de passe ferme les sessions du compte', async () => {
      const a = api(ctx, 'admin');
      const u = (await a.post('/users', { username: 'sess', displayName: 'Sess', role: 'caissier', password: 'secret12' })).json().user;
      const l = (await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'sess', password: 'secret12' } })).json();
      await a.put(`/users/${u.id}`, { password: 'nouveau123' });
      expect((await me(l.token)).statusCode).toBe(401);
      const { rows } = await ctx.pool.query('SELECT end_reason FROM auth_sessions WHERE id = $1', [l.session.id]);
      expect(rows[0].end_reason).toBe('compte_modifie');
    });
  });

  // ---------- Caisse ----------
  describe('gestion de caisse', () => {
    let opened: CashSession;

    it('refuse d’encaisser tant que la caisse est fermée', async () => {
      const r = await sell('caissier', 1, { method: 'carte' });
      expect(r.statusCode).toBe(409);
      expect(r.json().error.code).toBe('CASH_CLOSED');
      expect((await api(ctx, 'caissier').get('/cash/current')).json().session).toBeNull();
    });

    it('ouverture avec fond de caisse ; une seule caisse ouverte à la fois', async () => {
      const c = api(ctx, 'caissier');
      const r = await c.post('/cash/open', { openingFloat: 100_000 });
      expect(r.statusCode).toBe(201);
      opened = r.json().session;
      expect(opened).toMatchObject({ status: 'ouverte', openingFloat: 100_000, expectedCash: 100_000, openedBy: 'Caissier Test' });
      const again = await api(ctx, 'admin').post('/cash/open', { openingFloat: 0 });
      expect(again.statusCode).toBe(409);
    });

    it('ventes, entrées et sorties alimentent les espèces attendues', async () => {
      expect((await sell('caissier', 2, { method: 'especes', cashReceived: 20_000 })).statusCode).toBe(201); // +10 000 espèces
      expect((await sell('admin', 3, { method: 'carte' })).statusCode).toBe(201); // 15 000 carte
      const c = api(ctx, 'caissier');
      expect((await c.post('/cash/movements', { kind: 'entree', amount: 20_000, reason: 'Appoint monnaie' })).statusCode).toBe(201);
      const out = await c.post('/cash/movements', { kind: 'sortie', amount: 7_500, reason: 'Achat fournitures' });
      expect(out.statusCode).toBe(201);
      expect(out.json().session).toMatchObject({
        salesCount: 2, salesTotal: 25_000, cashSales: 10_000, cardSales: 15_000, cashIn: 20_000, cashOut: 7_500,
        expectedCash: 100_000 + 10_000 + 20_000 - 7_500,
      });
      // Une sortie ne peut pas dépasser les espèces présentes.
      const tooMuch = await c.post('/cash/movements', { kind: 'sortie', amount: 1_000_000, reason: 'Erreur' });
      expect(tooMuch.statusCode).toBe(400);
      // Motif obligatoire.
      expect((await c.post('/cash/movements', { kind: 'entree', amount: 1000, reason: ' ' })).statusCode).toBe(400);
    });

    it('clôture : espèces attendues figées, écart calculé, rapport Z', async () => {
      const c = api(ctx, 'caissier');
      const r = await c.post('/cash/close', { sessionId: opened.id, countedCash: 122_000, note: 'Pièce de 500 manquante' });
      expect(r.statusCode).toBe(200);
      const report = r.json().report as CashReport;
      expect(report.session).toMatchObject({ status: 'cloturee', expectedCash: 122_500, countedCash: 122_000, difference: -500, closedBy: 'Caissier Test' });
      expect(report.movements).toHaveLength(2);
      expect(report.byCashier.map((x) => x.name).sort()).toEqual(['Admin Test', 'Caissier Test']);
      expect(report.topProducts[0]).toMatchObject({ name: 'Confiture de grenade', quantity: 5, total: 25_000 });
      // Plus de vente ni de mouvement après la clôture.
      expect((await sell('caissier', 1, { method: 'carte' })).json().error.code).toBe('CASH_CLOSED');
      expect((await c.post('/cash/movements', { kind: 'entree', amount: 1000, reason: 'x' })).json().error.code).toBe('CASH_CLOSED');
      expect((await c.post('/cash/close', { sessionId: opened.id, countedCash: 0 })).statusCode).toBe(409);
    });

    it('historique des caisses réservé à l’administrateur', async () => {
      expect((await api(ctx, 'caissier').get('/cash/sessions')).statusCode).toBe(403);
      expect((await api(ctx, 'caissier').get(`/cash/sessions/${opened.id}`)).statusCode).toBe(403);
      const list = (await api(ctx, 'admin').get('/cash/sessions')).json().sessions as CashSession[];
      expect(list[0]).toMatchObject({ id: opened.id, difference: -500 });
      expect((await api(ctx, 'admin').get(`/cash/sessions/${opened.id}`)).json().report.session.id).toBe(opened.id);
    });

    it('une vente en cours de reprise reste retrouvable après la clôture', async () => {
      const a = api(ctx, 'admin');
      const s2 = (await a.post('/cash/open', { openingFloat: 0 })).json().session as CashSession;
      const body = { idempotencyKey: uuid(), lines: [{ productId: product.id, quantity: 1 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 5000 };
      expect((await a.post('/sales', body)).statusCode).toBe(201);
      await a.post('/cash/close', { sessionId: s2.id, countedCash: 0 });
      const replay = await a.post('/sales', body);
      expect(replay.statusCode).toBe(200);
      expect(replay.json().replayed).toBe(true);
    });
  });

  // ---------- Catégories ----------
  describe('matières premières', () => {
    it('création, modification, réordonnancement', async () => {
      const a = api(ctx, 'admin');
      const b = (await a.post('/categories', { name: 'Épices', color: 'sage' })).json().category as Category;
      expect(b).toMatchObject({ name: 'Épices', color: 'sage', active: true, productCount: 0 });
      expect(b.sortOrder).toBeGreaterThan(cat.sortOrder);
      const upd = (await a.put(`/categories/${b.id}`, { name: 'Épices & aromates', color: 'ink', active: true })).json().category;
      expect(upd).toMatchObject({ name: 'Épices & aromates', color: 'ink' });
      const reordered = (await a.post('/categories/reorder', { ids: [b.id, cat.id] })).json().categories as Category[];
      expect(reordered.map((c) => c.id)).toEqual([b.id, cat.id]);
      expect((await a.put(`/categories/${b.id}`, { name: 'X', color: 'rouge' })).statusCode).toBe(400); // hors charte
      expect((await a.post('/categories', { name: 'Confitures' })).statusCode).toBe(409); // doublon
    });

    it('désactivation : masquée pour la vente, visible pour l’administrateur', async () => {
      const a = api(ctx, 'admin');
      const d = (await a.post('/categories', { name: 'Saisonnier' })).json().category as Category;
      await a.put(`/categories/${d.id}`, { name: 'Saisonnier', color: 'olive', active: false });
      const visible = (await api(ctx, 'caissier').get('/categories')).json().categories as Category[];
      expect(visible.some((c) => c.id === d.id)).toBe(false);
      const all = (await a.get('/categories?includeInactive=true')).json().categories as Category[];
      expect(all.find((c) => c.id === d.id)).toMatchObject({ active: false });
    });

    it('suppression refusée si la matière première contient des produits ; caissier interdit', async () => {
      const a = api(ctx, 'admin');
      const used = await a.del(`/categories/${cat.id}`);
      expect(used.statusCode).toBe(409);
      expect(used.json().error.message).toContain('1 produit');
      const empty = (await a.post('/categories', { name: 'Vide' })).json().category;
      expect((await api(ctx, 'caissier').del(`/categories/${empty.id}`)).statusCode).toBe(403);
      expect((await a.del(`/categories/${empty.id}`)).statusCode).toBe(200);
      expect((await a.del(`/categories/${empty.id}`)).statusCode).toBe(404);
    });

    it('les produits exposent la teinte de leur matière première', async () => {
      const p = (await api(ctx, 'caissier').get('/products/by-barcode/84001053')).json().product as Product;
      expect(p.categoryColor).toBe('gold');
    });
  });

  // ---------- Revenus ----------
  describe('revenus', () => {
    it('tableau de bord : totaux, répartition, jours, matières premières, produits', async () => {
      const r = await api(ctx, 'admin').get(`/reports/revenue?from=${today()}&to=${today()}`);
      expect(r.statusCode, r.body).toBe(200);
      const rep = r.json().report as RevenueReport;
      expect(rep.summary).toMatchObject({ count: 3, total: 30_000, cash: 10_000, card: 20_000, items: 6, averageBasket: 10_000 });
      expect(rep.daily).toHaveLength(1);
      expect(rep.daily[0]).toMatchObject({ day: today(), total: 30_000, count: 3 });
      expect(rep.byCategory[0]).toMatchObject({ name: 'Confitures', color: 'gold', total: 30_000, quantity: 6 });
      expect(rep.topProducts[0]).toMatchObject({ name: 'Confiture de grenade', quantity: 6 });
      expect(rep.cashMovements).toEqual({ in: 20_000, out: 7_500 });
      expect(rep.hourly.reduce((n, h) => n + h.count, 0)).toBe(3);
    });

    it('une période de 7 jours renvoie 7 points et la période précédente', async () => {
      const to = today();
      const d = new Date(`${to}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 6);
      const from = d.toISOString().slice(0, 10);
      const rep = (await api(ctx, 'admin').get(`/reports/revenue?from=${from}&to=${to}`)).json().report as RevenueReport;
      expect(rep.daily).toHaveLength(7);
      expect(rep.previous).toEqual({ count: 0, total: 0 });
    });

    it('réservé à l’administrateur ; dates validées', async () => {
      expect((await api(ctx, 'caissier').get(`/reports/revenue?from=${today()}&to=${today()}`)).statusCode).toBe(403);
      expect((await api(ctx, 'admin').get('/reports/revenue?from=2026-02-10&to=2026-02-01')).statusCode).toBe(400);
      expect((await api(ctx, 'admin').get('/reports/revenue?from=2024-01-01&to=2026-02-01')).statusCode).toBe(400);
    });
  });

  // ---------- Utilisateurs (CRUD administrateur) ----------
  describe('gestion des utilisateurs', () => {
    it('création, modification complète, connexion avec le nouvel identifiant', async () => {
      const a = api(ctx, 'admin');
      const created = await a.post('/users', { username: 'nadia', displayName: 'Nadia', role: 'caissier', password: 'secret12' });
      expect(created.statusCode).toBe(201);
      const u = created.json().user as UserSummary;
      expect(u).toMatchObject({ username: 'nadia', role: 'caissier', active: true, openSessions: 0, salesCount: 0, lastSeenAt: null });
      const upd = (await a.put(`/users/${u.id}`, { username: 'nadia.b', displayName: 'Nadia Ben Ali', role: 'admin' })).json().user;
      expect(upd).toMatchObject({ username: 'nadia.b', displayName: 'Nadia Ben Ali', role: 'admin' });
      const login = await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'nadia.b', password: 'secret12' } });
      expect(login.statusCode).toBe(200);
      const list = (await a.get('/users')).json().users as UserSummary[];
      expect(list.find((x) => x.id === u.id)).toMatchObject({ openSessions: 1 });
      expect(list.find((x) => x.id === u.id)!.lastSeenAt).not.toBeNull();
      expect((await a.post('/users', { username: 'nadia.b', displayName: 'X', role: 'caissier', password: 'secret12' })).statusCode).toBe(409);
      expect((await a.post('/users', { username: 'A B', displayName: 'X', role: 'caissier', password: 'secret12' })).statusCode).toBe(400);
    });

    it('suppression : compte sans historique supprimé, compte avec ventes refusé, soi-même refusé', async () => {
      const a = api(ctx, 'admin');
      const u = (await a.post('/users', { username: 'temp2', displayName: 'Temp', role: 'caissier', password: 'secret12' })).json().user;
      expect((await a.del(`/users/${u.id}`)).statusCode).toBe(200);
      expect((await a.get('/users')).json().users.some((x: UserSummary) => x.id === u.id)).toBe(false);
      const withSales = (await a.get('/users')).json().users.find((x: UserSummary) => x.username === 'caisse1') as UserSummary;
      expect(withSales.salesCount).toBeGreaterThan(0);
      const refused = await a.del(`/users/${withSales.id}`);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.message).toContain('désactivez');
      const me = (await a.get('/users')).json().users.find((x: UserSummary) => x.username === 'admin') as UserSummary;
      expect((await a.del(`/users/${me.id}`)).statusCode).toBe(400);
      expect((await api(ctx, 'caissier').del(`/users/${u.id}`)).statusCode).toBe(403);
    });

    it('il reste toujours au moins un administrateur actif', async () => {
      const a = api(ctx, 'admin');
      const users = (await a.get('/users')).json().users as UserSummary[];
      // Rétrograde tous les autres administrateurs : le dernier ne peut plus être désactivé par un autre compte.
      for (const x of users.filter((x) => x.role === 'admin' && x.username !== 'admin')) await a.put(`/users/${x.id}`, { role: 'caissier' });
      const solo = await ctx.pool.query(`SELECT count(*)::int n FROM users WHERE role = 'admin' AND active`);
      expect(solo.rows[0].n).toBe(1);
      const me = users.find((x) => x.username === 'admin')!;
      expect((await a.put(`/users/${me.id}`, { active: false })).statusCode).toBe(400);
    });
  });
});
