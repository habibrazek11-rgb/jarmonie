import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Product } from '@jarmonie/shared';
import { api, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';
import { migrate } from '../src/migrate.js';
import { fileURLToPath } from 'node:url';

describe.skipIf(!TEST_URL)('API Jar\'Monie Caisse (PostgreSQL réel)', () => {
  let ctx: TestCtx;
  let harissa: Product; // 8,500 TND, stock 20
  let rare: Product; // 3,250 TND, stock 5 (ventes concurrentes)
  let granola: Product; // 12,000 TND, stock 10

  beforeAll(async () => {
    ctx = await setup();
    const admin = api(ctx, 'admin');
    const cat = (await admin.post('/categories', { name: 'Harissa' })).json().category;
    const mk = async (sku: string, barcode: string, name: string, price: number, initialStock: number) =>
      (await admin.post('/products', { sku, barcode, name, variant: '100 g', categoryId: cat.id, price, initialStock })).json().product as Product;
    harissa = await mk('JM-021', '84001021', "Harissa L'Originelle", 8500, 20);
    rare = await mk('JM-022', '84001022', 'Harissa La Signature', 3250, 5);
    granola = await mk('JM-025', '84001025', 'Granola', 12000, 10);
    // Les encaissements exigent une session de caisse ouverte.
    expect((await admin.post('/cash/open', { openingFloat: 50000 })).statusCode).toBe(201);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('les migrations sont idempotentes', async () => {
    const again = await migrate(ctx.pool, fileURLToPath(new URL('../migrations', import.meta.url)), () => undefined);
    expect(again).toEqual([]);
  });

  it('refuse un mauvais mot de passe et une requête sans jeton', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'admin', password: 'faux' } });
    expect(r.statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/products' })).statusCode).toBe(401);
  });

  it('applique les permissions caissier côté serveur', async () => {
    const c = api(ctx, 'caissier');
    expect((await c.put(`/products/${harissa.id}`, { ...harissa, price: 1 })).statusCode).toBe(403);
    expect((await c.post('/stock/adjustments', { productId: harissa.id, mode: 'delta', value: 5, reason: 'reapprovisionnement' })).statusCode).toBe(403);
    expect((await c.post('/products', { sku: 'X', name: 'X', price: 1 })).statusCode).toBe(403);
    expect((await c.get('/users')).statusCode).toBe(403);
    expect((await c.get('/products')).statusCode).toBe(200);
  });

  it('parcours complet : scan → panier → encaissement espèces → stock → historique', async () => {
    const c = api(ctx, 'caissier');
    const scanned = (await c.get('/products/by-barcode/84001021')).json().product as Product;
    expect(scanned.id).toBe(harissa.id);
    const search = (await c.get('/products?q=granola')).json().products as Product[];
    expect(search.map((p) => p.id)).toEqual([granola.id]);

    const key = uuid();
    const body = {
      idempotencyKey: key,
      lines: [{ productId: harissa.id, quantity: 2 }, { productId: granola.id, quantity: 1 }],
      discount: { type: 'none' },
      payment: { method: 'especes', cashReceived: 40000 },
      expectedTotal: 29000,
    };
    const r = await c.post('/sales', body);
    expect(r.statusCode).toBe(201);
    const { sale, replayed } = r.json();
    expect(replayed).toBe(false);
    expect(sale.ticketNumber).toMatch(/^JM-\d{6}$/);
    expect(sale.total).toBe(29000);
    expect(sale.payment).toMatchObject({ method: 'especes', cashReceived: 40000, change: 11000 });
    expect(sale.lines).toHaveLength(2);

    const after = (await c.get('/products/by-barcode/84001021')).json().product as Product;
    expect(after.stock).toBe(18);

    const moves = (await c.get(`/stock/movements?productId=${harissa.id}`)).json().movements;
    expect(moves[0]).toMatchObject({ delta: -2, reason: 'vente', saleTicket: sale.ticketNumber });

    const hist = (await c.get('/sales')).json();
    expect(hist.sales[0].ticketNumber).toBe(sale.ticketNumber);
    expect(hist.summary.count).toBeGreaterThanOrEqual(1);

    // Réimpression : la vente se relit à l'identique.
    expect((await c.get(`/sales/${sale.id}`)).json().sale).toEqual(sale);
  });

  it('reprise après perte de réponse : la clé retrouve la vente, un nouvel envoi ne la duplique pas', async () => {
    const c = api(ctx, 'caissier');
    const key = uuid();
    expect((await c.get(`/sales/by-key/${key}`)).statusCode).toBe(404);
    const body = {
      idempotencyKey: key,
      lines: [{ productId: harissa.id, quantity: 1 }],
      discount: { type: 'none' },
      payment: { method: 'carte', cardReference: 'AUTH-1234' },
      expectedTotal: 8500,
    };
    const first = await c.post('/sales', body); // réponse « perdue » côté client
    expect(first.statusCode).toBe(201);
    const recovered = await c.get(`/sales/by-key/${key}`);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().sale.ticketNumber).toBe(first.json().sale.ticketNumber);

    const retry = await c.post('/sales', body);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ replayed: true, sale: { ticketNumber: first.json().sale.ticketNumber } });
    const stock = (await c.get('/products/by-barcode/84001021')).json().product.stock;
    expect(stock).toBe(17); // décrémenté une seule fois
  });

  it('refuse de réutiliser une clé pour un autre panier', async () => {
    const c = api(ctx, 'caissier');
    const key = uuid();
    const base = { idempotencyKey: key, discount: { type: 'none' }, payment: { method: 'carte' } };
    expect((await c.post('/sales', { ...base, lines: [{ productId: granola.id, quantity: 1 }], expectedTotal: 12000 })).statusCode).toBe(201);
    const r = await c.post('/sales', { ...base, lines: [{ productId: granola.id, quantity: 2 }], expectedTotal: 24000 });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('ventes concurrentes : le stock ne devient jamais négatif', async () => {
    const c = api(ctx, 'caissier');
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        c.post('/sales', {
          idempotencyKey: uuid(),
          lines: [{ productId: rare.id, quantity: 1 }],
          discount: { type: 'none' },
          payment: { method: 'carte' },
          expectedTotal: 3250,
        }),
      ),
    );
    const ok = attempts.filter((r) => r.statusCode === 201);
    const refused = attempts.filter((r) => r.statusCode === 409);
    expect(ok).toHaveLength(5);
    expect(refused).toHaveLength(5);
    for (const r of refused) {
      expect(r.json().error.code).toBe('INSUFFICIENT_STOCK');
      expect(r.json().error.details[0]).toMatchObject({ productId: rare.id, available: 0, requested: 1 });
    }
    const p = (await c.get('/products/by-barcode/84001022')).json().product;
    expect(p.stock).toBe(0);
  });

  it('envois simultanés de la même clé : une seule vente', async () => {
    const c = api(ctx, 'caissier');
    const body = {
      idempotencyKey: uuid(),
      lines: [{ productId: granola.id, quantity: 1 }],
      discount: { type: 'none' },
      payment: { method: 'especes', cashReceived: 12000 },
      expectedTotal: 12000,
    };
    const before = (await c.get('/products/by-barcode/84001025')).json().product.stock;
    const res = await Promise.all(Array.from({ length: 5 }, () => c.post('/sales', body)));
    const tickets = new Set(res.map((r) => r.json().sale?.ticketNumber));
    expect(res.every((r) => r.statusCode === 200 || r.statusCode === 201)).toBe(true);
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(tickets.size).toBe(1);
    const after = (await c.get('/products/by-barcode/84001025')).json().product.stock;
    expect(after).toBe(before - 1);
  });

  it('remises : plafond caissier, administrateur illimité, total recalculé côté serveur', async () => {
    const c = api(ctx, 'caissier');
    const a = api(ctx, 'admin');
    const sale = (discount: object, expectedTotal: number) => ({
      idempotencyKey: uuid(), lines: [{ productId: harissa.id, quantity: 1 }], discount, payment: { method: 'carte' }, expectedTotal,
    });
    const over = await c.post('/sales', sale({ type: 'percent', value: 15 }, 7225));
    expect(over.statusCode).toBe(403);
    expect(over.json().error.code).toBe('DISCOUNT_NOT_ALLOWED');
    const overAmount = await c.post('/sales', sale({ type: 'amount', value: 1000 }, 7500)); // 11,76 % > 10 %
    expect(overAmount.json().error.code).toBe('DISCOUNT_NOT_ALLOWED');
    const ok = await c.post('/sales', sale({ type: 'percent', value: 10 }, 7650));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().sale).toMatchObject({ subtotal: 8500, discount: 850, total: 7650, discountLabel: 'Remise 10 %' });
    const big = await a.post('/sales', sale({ type: 'percent', value: 50 }, 4250));
    expect(big.statusCode).toBe(201);
    const mismatch = await c.post('/sales', sale({ type: 'none' }, 8000));
    expect(mismatch.json().error.code).toBe('TOTAL_MISMATCH');
  });

  it('ticket de réduction : taux fixé par la boutique, indépendant du plafond caissier', async () => {
    const c = api(ctx, 'caissier');
    const a = api(ctx, 'admin');
    const sale = (value: number, expectedTotal: number) => ({
      idempotencyKey: uuid(), lines: [{ productId: harissa.id, quantity: 1 }], discount: { type: 'coupon', value }, payment: { method: 'carte' }, expectedTotal,
    });
    const { settings } = (await c.get('/settings')).json();
    expect(settings.couponPercent).toBe(10); // absent de la base d'une version précédente : valeur par défaut
    const invented = await c.post('/sales', sale(50, 4250));
    expect(invented.json().error.code).toBe('DISCOUNT_NOT_ALLOWED');

    expect((await a.put('/settings', { ...settings, cashierMaxDiscountPercent: 0 })).statusCode).toBe(200);
    const ok = await c.post('/sales', sale(10, 7650));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().sale).toMatchObject({ subtotal: 8500, discount: 850, total: 7650, discountLabel: 'Ticket de réduction 10 %' });

    await a.put('/settings', { ...settings, couponPercent: 0 });
    expect((await c.post('/sales', sale(10, 7650))).json().error.code).toBe('DISCOUNT_NOT_ALLOWED');
    await a.put('/settings', settings);
  });

  it('espèces insuffisantes et produit sans prix refusés', async () => {
    const c = api(ctx, 'caissier');
    const r = await c.post('/sales', {
      idempotencyKey: uuid(), lines: [{ productId: granola.id, quantity: 1 }], discount: { type: 'none' },
      payment: { method: 'especes', cashReceived: 5000 }, expectedTotal: 12000,
    });
    expect(r.json().error.code).toBe('INSUFFICIENT_CASH');

    const a = api(ctx, 'admin');
    const free = (await a.post('/products', { sku: 'JM-099', name: 'Sans prix', price: 0, initialStock: 3 })).json().product;
    const r2 = await c.post('/sales', {
      idempotencyKey: uuid(), lines: [{ productId: free.id, quantity: 1 }], discount: { type: 'none' },
      payment: { method: 'carte' }, expectedTotal: 0,
    });
    expect(r2.json().error.code).toBe('PRODUCT_UNAVAILABLE');
  });

  it('ajustements de stock administrateur, jamais négatifs', async () => {
    const a = api(ctx, 'admin');
    const r = await a.post('/stock/adjustments', { productId: rare.id, mode: 'delta', value: 12, reason: 'reapprovisionnement', note: 'Livraison' });
    expect(r.json().product.stock).toBe(12);
    const neg = await a.post('/stock/adjustments', { productId: rare.id, mode: 'delta', value: -50, reason: 'ajustement' });
    expect(neg.json().error.code).toBe('INSUFFICIENT_STOCK');
    const set = await a.post('/stock/adjustments', { productId: rare.id, mode: 'set', value: 7, reason: 'inventaire' });
    expect(set.json().product.stock).toBe(7);
  });

  it('listes administrateur : mouvements récents et utilisateurs', async () => {
    const a = api(ctx, 'admin');
    const moves = await a.get('/stock/movements?limit=60');
    expect(moves.statusCode, moves.body).toBe(200);
    expect(moves.json().movements.length).toBeGreaterThan(0);
    const users = await a.get('/users');
    expect(users.statusCode, users.body).toBe(200);
    expect(users.json().users.map((u: { username: string }) => u.username)).toContain('caisse1');
  });

  it('un compte désactivé perd immédiatement sa session', async () => {
    const a = api(ctx, 'admin');
    const u = (await a.post('/users', { username: 'temp', displayName: 'Temp', role: 'caissier', password: 'secret12' })).json().user;
    const login = await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'temp', password: 'secret12' } });
    const token = login.json().token;
    expect((await ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    await a.put(`/users/${u.id}`, { active: false });
    expect((await ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
  });
});
