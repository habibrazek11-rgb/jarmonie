import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardEmployee, Category, HrAccount, MonthRow, Permission, Product, StockMovement } from '@jarmonie/shared';
import { DEFAULT_SCHEDULE, workedMinutes } from '@jarmonie/shared';
import { api, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';

describe.skipIf(!TEST_URL)('Unités de stock, autorisations et personnel', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await setup();
    await api(ctx, 'admin').post('/cash/open', { openingFloat: 0 });
  });
  afterAll(async () => { await ctx?.cleanup(); });
  const sell = (who: 'admin' | 'caissier', p: Product, quantity: number) => api(ctx, who).post('/sales', {
    idempotencyKey: uuid(), lines: [{ productId: p.id, quantity }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: p.price * quantity,
  });
  const moves = async (id: number) => (await api(ctx, 'admin').get(`/stock/movements?productId=${id}`)).json().movements as StockMovement[];

  describe('unités', () => {
    let p: Product;
    it('matière première en kg ; un article de 250 g vendu retire 250 g du stock', async () => {
      const a = api(ctx, 'admin');
      const cat = (await a.post('/categories', { name: 'Épices', color: 'gold', unit: 'kg' })).json().category;
      expect(cat.unit).toBe('kg');
      // Une modification qui ne parle pas de l'unité ne la change pas.
      expect((await a.put(`/categories/${cat.id}`, { name: 'Épices', color: 'gold', active: false })).json().category.unit).toBe('kg');
      p = (await a.post('/products', { sku: 'U1', name: 'Curcuma', variant: '250 g', categoryId: cat.id, price: 4000, unit: 'kg', unitQuantity: 250, initialStock: 1100, lowStockThreshold: 500 })).json().product;
      expect(p).toMatchObject({ unit: 'kg', unitQuantity: 250, stock: 1100 });
      expect((await sell('caissier', p, 3)).statusCode).toBe(201);
      const [last] = await moves(p.id);
      expect(last).toMatchObject({ delta: -750, unit: 'kg', reason: 'vente' });
      // 350 g restants : un seul article possible, pas deux.
      const no = await sell('caissier', p, 2);
      expect(no.json().error.code).toBe('INSUFFICIENT_STOCK');
      expect(no.json().error.details[0]).toMatchObject({ requested: 2, available: 1 });
      expect((await sell('caissier', p, 1)).statusCode).toBe(201);
      expect((await a.get('/products?q=U1')).json().products[0].stock).toBe(100);
    });

    it('kg → g : même stock ; modification sans unité : inchangée', async () => {
      const a = api(ctx, 'admin');
      const body = { sku: 'U1', name: 'Curcuma', variant: '250 g', categoryId: p.categoryId, price: 4000 };
      const before = (await moves(p.id)).length;
      expect((await a.put(`/products/${p.id}`, { ...body, unit: 'g', unitQuantity: 200 })).json().product).toMatchObject({ unit: 'g', unitQuantity: 200, stock: 100 });
      expect((await a.put(`/products/${p.id}`, body)).json().product).toMatchObject({ unit: 'g', unitQuantity: 200, stock: 100 });
      expect((await moves(p.id)).length).toBe(before);
    });

    it('pièces → grammes : le nombre d’articles en stock est conservé et tracé, dans les deux sens', async () => {
      const a = api(ctx, 'admin');
      const x = (await a.post('/products', { sku: 'U2', name: 'Piment', price: 3000, initialStock: 10 })).json().product as Product;
      expect(x).toMatchObject({ unit: null, unitQuantity: 1 });
      const body = { sku: 'U2', name: 'Piment', price: 3000 };
      expect((await a.put(`/products/${x.id}`, { ...body, unit: 'g', unitQuantity: 250 })).json().product).toMatchObject({ stock: 2500, unit: 'g' });
      expect((await moves(x.id)).map((m) => [m.delta, m.unit])).toEqual([[2500, 'g'], [-10, null], [10, null]]);
      expect((await a.put(`/products/${x.id}`, { ...body, unit: null })).json().product).toMatchObject({ stock: 10, unit: null, unitQuantity: 1 });
    });

    it('unité libre acceptée, unité ou quantité invalide refusée', async () => {
      const a = api(ctx, 'admin');
      expect((await a.post('/products', { sku: 'U3', name: 'Thé', price: 1000, unit: 'sachet', unitQuantity: 2, initialStock: 20 })).json().product).toMatchObject({ unit: 'sachet', unitQuantity: 2 });
      expect((await a.post('/products', { sku: 'U4', name: 'X', price: 1, unit: '<b>' })).statusCode).toBe(400);
      expect((await a.post('/products', { sku: 'U4', name: 'X', price: 1, unit: 'g', unitQuantity: 0 })).statusCode).toBe(400);
    });
  });

  describe('stock des matières premières et produits à plusieurs matières premières', () => {
    const cat = async (body: object) => (await api(ctx, 'admin').post('/categories', { color: 'gold', ...body })).json().category as Category;
    const stockOf = async (id: number) => ((await api(ctx, 'admin').get('/categories?includeInactive=true')).json().categories as Category[]).find((c) => c.id === id)!.stock;
    const catMoves = async (id: number) => (await api(ctx, 'admin').get(`/stock/movements?categoryId=${id}`)).json().movements as StockMovement[];
    let cafe: Category, lait: Category, latte: Product;

    it('une vente retire la quantité de chaque matière première et une pièce du produit', async () => {
      const a = api(ctx, 'admin');
      cafe = await cat({ name: 'Café', unit: 'kg', stock: 100, lowStockThreshold: 40 });
      lait = await cat({ name: 'Lait', unit: 'ml', stock: 1000 });
      expect(cafe).toMatchObject({ stock: 100, lowStockThreshold: 40 });
      latte = (await a.post('/products', { sku: 'L1', name: 'Latte', price: 4000, initialStock: 20, drawOnStock: false, categories: [{ categoryId: cafe.id, quantity: 18 }, { categoryId: lait.id, quantity: 150 }] })).json().product;
      expect(latte).toMatchObject({ categoryId: cafe.id, categoryName: 'Café', stock: 20 });
      expect(latte.categories).toEqual([{ categoryId: cafe.id, name: 'Café', unit: 'kg', quantity: 18, drawn: 0 }, { categoryId: lait.id, name: 'Lait', unit: 'ml', quantity: 150, drawn: 0 }]);
      expect((await sell('caissier', latte, 2)).statusCode).toBe(201);
      expect([await stockOf(cafe.id), await stockOf(lait.id)]).toEqual([64, 700]);
      expect((await catMoves(cafe.id))[0]).toMatchObject({ delta: -36, unit: 'kg', reason: 'vente', productName: 'Matière première Café', productId: null, saleTicket: expect.stringContaining('JM-') });
      expect((await a.get('/products?q=L1')).json().products[0].stock).toBe(18);
      // Le produit apparaît dans ses deux catégories.
      for (const k of [cafe, lait]) expect((await a.get(`/products?categoryId=${k.id}`)).json().products.map((x: Product) => x.id)).toContain(latte.id);
    });

    it('stock de matière première insuffisant : vente refusée en entier, rien n’est retiré, la matière première est nommée', async () => {
      const a = api(ctx, 'admin');
      const ristretto = (await a.post('/products', { sku: 'L2', name: 'Ristretto', price: 1000, trackStock: false, categories: [{ categoryId: cafe.id, quantity: 20 }] })).json().product as Product;
      const r = await api(ctx, 'caissier').post('/sales', {
        idempotencyKey: uuid(), lines: [{ productId: latte.id, quantity: 2 }, { productId: ristretto.id, quantity: 2 }], // 36 + 40 > 64
        discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 10_000,
      });
      expect(r.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: expect.arrayContaining([expect.objectContaining({ productId: ristretto.id, category: 'Café' })]) });
      expect(r.json().error.message).toContain('Café');
      expect([await stockOf(cafe.id), await stockOf(lait.id)]).toEqual([64, 700]);
      // Produit sans stock propre : seule la catégorie le limite.
      expect((await sell('caissier', ristretto, 1)).statusCode).toBe(201);
      expect(await stockOf(cafe.id)).toBe(44);
    });

    it('ventes simultanées sur la même matière première : jamais de stock négatif', async () => {
      const a = api(ctx, 'admin');
      await a.post('/stock/adjustments', { categoryId: cafe.id, mode: 'set', value: 90, reason: 'inventaire' }); // 5 × 18
      const all = await Promise.all(Array.from({ length: 9 }, () => sell('caissier', latte, 1)));
      const ok = all.filter((x) => x.statusCode === 201).length;
      expect(ok).toBe(Math.min(5, Math.floor(700 / 150)));
      expect(all.every((x) => [201, 409].includes(x.statusCode))).toBe(true);
      expect([await stockOf(cafe.id), await stockOf(lait.id)]).toEqual([90 - ok * 18, 700 - ok * 150]);
    });

    it('mouvements : réservés à « Modifier les stocks », un produit ou une matière première, jamais négatif', async () => {
      const a = api(ctx, 'admin');
      const body = { categoryId: lait.id, mode: 'delta', value: 500, reason: 'reapprovisionnement' };
      expect((await api(ctx, 'caissier').post('/stock/adjustments', body)).statusCode).toBe(403);
      expect((await a.post('/stock/adjustments', body)).json().category.stock).toBe(600);
      expect((await a.post('/stock/adjustments', { ...body, value: -601 })).json().error.code).toBe('INSUFFICIENT_STOCK');
      expect((await a.post('/stock/adjustments', { ...body, productId: latte.id })).statusCode).toBe(400);
    });

    it('modification sans liste : matières premières conservées ; matière première en double ou inconnue refusée', async () => {
      const a = api(ctx, 'admin');
      const body = { sku: 'L1', name: 'Latte', price: 4500 };
      expect((await a.put(`/products/${latte.id}`, { ...body, categoryId: cafe.id })).json().product.categories).toHaveLength(2);
      expect((await a.put(`/products/${latte.id}`, { ...body, categories: [{ categoryId: lait.id, quantity: 1 }, { categoryId: lait.id, quantity: 2 }] })).statusCode).toBe(400);
      expect((await a.put(`/products/${latte.id}`, { ...body, categories: [{ categoryId: 999_999, quantity: 1 }] })).statusCode).toBe(400);
      expect((await a.put(`/products/${latte.id}`, { ...body, categories: [{ categoryId: lait.id, quantity: 200 }, { categoryId: cafe.id, quantity: 18 }] })).json().product).toMatchObject({ categoryId: lait.id, categoryName: 'Lait' });
    });

    it('unité ajoutée à une matière première existante : consommation lue dans la contenance des produits', async () => {
      const a = api(ctx, 'admin');
      const k = await cat({ name: 'Huiles' });
      expect(k).toMatchObject({ unit: null, stock: null });
      const add = async (sku: string, variant: string) => { await a.post('/products', { sku, name: 'Huile', variant, categoryId: k.id, price: 1000, initialStock: 4 }); };
      await add('H1', '500 ml'); await add('H2', '1 L'); await add('H3', 'grande');
      const quantities = async () => ((await a.get(`/products?categoryId=${k.id}`)).json().products as Product[]).sort((x, y) => x.sku.localeCompare(y.sku)).map((x) => [x.stock, x.categories[0]!.quantity]);
      const body = { name: 'Huiles', color: 'olive' };
      await a.put(`/categories/${k.id}`, { ...body, unit: 'L' });
      expect(await quantities()).toEqual([[4, 0], [4, 0], [4, 0]]);
      expect((await a.put(`/categories/${k.id}`, { ...body, unit: 'L', stock: 5000, applyUnit: true })).json().category.stock).toBe(5000);
      expect(await quantities()).toEqual([[4, 500], [4, 1000], [4, 0]]); // le stock des produits ne change pas
      // Modification sans stock ni unité (masquer la catégorie) : rien ne bouge.
      expect((await a.put(`/categories/${k.id}`, { ...body, active: false })).json().category).toMatchObject({ unit: 'L', stock: 5000 });
      // Autre mesure : le stock doit être ressaisi.
      expect((await a.put(`/categories/${k.id}`, { ...body, unit: 'g' })).statusCode).toBe(400);
      expect((await a.put(`/categories/${k.id}`, { ...body, unit: 'ml' })).json().category).toMatchObject({ unit: 'ml', stock: 5000 });
      expect((await a.put(`/categories/${k.id}`, { ...body, unit: null, stock: 7 })).json().category).toMatchObject({ unit: null, stock: 7 });
      expect(await quantities()).toEqual([[4, 0], [4, 0], [4, 0]]);
    });

    it('matière première sans unité ni stock : complétée depuis la fiche produit, jamais remplacée ensuite', async () => {
      const a = api(ctx, 'admin');
      const k = await cat({ name: 'Sucre' });
      const voisin = (await a.post('/products', { sku: 'S0', name: 'Voisin', price: 1000, initialStock: 5, categories: [{ categoryId: k.id, quantity: 1 }] })).json().product as Product;
      const p = (await a.post('/products', { sku: 'S1', name: 'Thé sucré', price: 1000, initialStock: 10, drawOnStock: false, categories: [{ categoryId: k.id, quantity: 12, unit: 'kg', stock: 2000 }] })).json().product as Product;
      expect(p.categories[0]).toMatchObject({ unit: 'kg', quantity: 12 });
      const get = async () => ((await a.get('/categories')).json().categories as Category[]).find((c) => c.id === k.id)!;
      // Seuil proposé (20 %), et plus petite quantité consommée par un article en vente (celle du voisin a été remise à 0).
      expect(await get()).toMatchObject({ unit: 'kg', stock: 2000, lowStockThreshold: 400, smallestUse: 12 });
      expect((await catMoves(k.id))[0]).toMatchObject({ delta: 2000, unit: 'kg', note: 'Stock initial' });
      // « 1 pièce » n'est pas devenu « 1 gramme » pour l'autre produit.
      expect((await a.get('/products?q=S0')).json().products[0].categories[0].quantity).toBe(0);
      expect((await sell('caissier', p, 5)).statusCode).toBe(201);
      expect((await get()).stock).toBe(1940);
      const body = { sku: 'S1', name: 'Thé sucré', price: 1000 };
      for (const bad of [{ unit: 'ml' }, { stock: 9 }]) {
        expect((await a.put(`/products/${p.id}`, { ...body, categories: [{ categoryId: k.id, quantity: 12, ...bad }] })).statusCode).toBe(409);
      }
      expect((await a.put(`/products/${p.id}`, { ...body, categories: [{ categoryId: k.id, quantity: 15, unit: 'g' }] })).statusCode).toBe(200); // g et kg : même mesure
      expect(await get()).toMatchObject({ unit: 'kg', stock: 1940 });
      expect((await a.del(`/products/${voisin.id}`)).statusCode).toBe(200);
    });

    describe('matières premières prélevées à l’entrée en stock du produit', () => {
      let k: Category, p: Product;
      const body = { sku: 'P1', name: 'Sirop', price: 2000 };
      const get = async () => (await api(ctx, 'admin').get('/products?q=P1')).json().products[0] as Product;
      const state = async () => { const x = await get(); return [await stockOf(k.id), x.stock, x.categories[0]?.drawn]; };
      const adjust = (b: object) => api(ctx, 'admin').post('/stock/adjustments', { productId: p.id, mode: 'delta', ...b });

      it('création : le stock de la matière première baisse aussitôt ; insuffisant, rien n’est créé', async () => {
        const a = api(ctx, 'admin');
        k = await cat({ name: 'Rose', unit: 'ml', stock: 2000 });
        const create = (initialStock: number) => a.post('/products', { ...body, initialStock, categories: [{ categoryId: k.id, quantity: 100 }] });
        const refused = await create(21);
        expect(refused.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', message: expect.stringContaining('Rose') });
        expect((await a.get('/products?q=P1')).json().products).toHaveLength(0);
        p = (await create(10)).json().product;
        expect(p).toMatchObject({ drawOnStock: true, stock: 10 });
        expect(await state()).toEqual([1000, 10, 1000]);
        expect((await catMoves(k.id))[0]).toMatchObject({ delta: -1000, reason: 'fabrication', note: 'Sirop : 10 articles en stock' });
      });

      it('vente : rien n’est retiré deux fois, même si la matière première est vide', async () => {
        await api(ctx, 'admin').post('/stock/adjustments', { categoryId: k.id, mode: 'set', value: 0, reason: 'inventaire' });
        expect((await sell('caissier', p, 2)).statusCode).toBe(201);
        expect(await state()).toEqual([0, 8, 800]);
        await api(ctx, 'admin').post('/stock/adjustments', { categoryId: k.id, mode: 'set', value: 1000, reason: 'inventaire' });
      });

      it('mouvements : ajout prélevé, inventaire à la baisse rendu, casse non rendue, choix respecté', async () => {
        await adjust({ value: 5, reason: 'reapprovisionnement' });
        expect(await state()).toEqual([500, 13, 1300]);
        expect((await adjust({ value: 6, reason: 'reapprovisionnement' })).json().error.code).toBe('INSUFFICIENT_STOCK');
        expect(await state()).toEqual([500, 13, 1300]);
        await adjust({ mode: 'set', value: 10, reason: 'inventaire' });
        expect(await state()).toEqual([800, 10, 1000]);
        await adjust({ value: -1, reason: 'ajustement' });
        expect(await state()).toEqual([800, 9, 900]);
        // Articles ajoutés sans prélever : retirés de la catégorie à la vente, une fois les autres écoulés.
        await adjust({ value: 1, reason: 'reapprovisionnement', updateCategories: false });
        expect(await state()).toEqual([800, 10, 900]);
        expect((await sell('caissier', p, 10)).statusCode).toBe(201);
        expect(await state()).toEqual([700, 0, 0]);
        await adjust({ value: 4, reason: 'reapprovisionnement' });
        expect(await state()).toEqual([300, 4, 400]);
      });

      it('fiche modifiée : nom sans effet, consommation, mode et matière première ajustent le stock', async () => {
        const a = api(ctx, 'admin');
        const put = (b: object) => a.put(`/products/${p.id}`, { ...body, categoryId: k.id, ...b });
        const uses = (quantity: number) => ({ categories: [{ categoryId: k.id, quantity }] });
        await put({ name: 'Sirop rose' });
        expect(await state()).toEqual([300, 4, 400]);
        await put(uses(50));
        expect(await state()).toEqual([500, 4, 200]);
        expect((await put(uses(200))).json().error.code).toBe('INSUFFICIENT_STOCK'); // 800 − 200 > 500
        await put({ drawOnStock: false });
        expect(await state()).toEqual([700, 4, 0]);
        await put({ drawOnStock: true });
        expect(await state()).toEqual([500, 4, 200]);
        await put({ trackStock: false });
        expect(await state()).toEqual([700, 4, 0]);
        await put({ trackStock: true });
        await put({ categoryId: null, categories: [] });
        expect(await stockOf(k.id)).toBe(700);
        await put(uses(100));
        expect(await state()).toEqual([300, 4, 400]);
      });

      it('produit jamais vendu supprimé : le stock revient ; changement de mesure : plus rien de prélevé', async () => {
        const a = api(ctx, 'admin');
        const x = (await a.post('/products', { sku: 'P2', name: 'Essai', price: 1, initialStock: 3, categories: [{ categoryId: k.id, quantity: 100 }] })).json().product as Product;
        expect(await stockOf(k.id)).toBe(0);
        expect((await a.del(`/products/${x.id}`)).statusCode).toBe(200);
        expect(await stockOf(k.id)).toBe(300);
        await a.put(`/categories/${k.id}`, { name: 'Rose', color: 'gold', unit: 'g', stock: 50 });
        expect(await state()).toEqual([50, 4, 0]);
      });

      it('créations et ventes simultanées : jamais de stock négatif ni d’interblocage', async () => {
        const a = api(ctx, 'admin');
        const m = await cat({ name: 'M1', unit: 'g', stock: 100 });
        const n = await cat({ name: 'M2', unit: 'g', stock: 100 });
        const all = await Promise.all(Array.from({ length: 8 }, (_, i) => a.post('/products', {
          sku: `C${i}`, name: 'C', price: 1, initialStock: 2, categories: (i % 2 ? [m, n] : [n, m]).map((c) => ({ categoryId: c.id, quantity: 10 })),
        })));
        expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 200, 409, 409, 409]);
        expect([await stockOf(m.id), await stockOf(n.id)]).toEqual([0, 0]);
      });
    });

    it('base plus ancienne que le programme : message clair, la connexion reste possible', async () => {
      await ctx.pool.query('ALTER TABLE products RENAME COLUMN draw_on_stock TO ancien');
      try {
        expect((await api(ctx, 'admin').get('/products')).statusCode).toBe(200); // p.* : seule la lecture des colonnes nommées échoue
        await ctx.pool.query('ALTER TABLE product_categories RENAME COLUMN drawn TO ancien');
        const r = await api(ctx, 'admin').get('/products');
        expect([r.statusCode, r.json().error.code]).toEqual([500, 'DB_OUTDATED']);
        const login = await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'admin', password: 'motdepasse' } });
        expect([login.statusCode, login.json().start]).toEqual([200, null]);
      } finally {
        await ctx.pool.query('ALTER TABLE products RENAME COLUMN ancien TO draw_on_stock');
        await ctx.pool.query('ALTER TABLE product_categories RENAME COLUMN ancien TO drawn').catch(() => undefined);
      }
    });

    it('connexion : renvoie tout le premier écran ; rien en cas de mot de passe faux', async () => {
      const login = (username: string, password: string) => ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username, password } });
      const u = { username: 'rapide', displayName: 'Rapide', role: 'caissier', password: 'secret12', permissions: ['sale.create'] };
      await api(ctx, 'admin').post('/users', u);
      const r = (await login('rapide', 'secret12')).json();
      expect(r.start.settings).toHaveProperty('shopName');
      expect(r.start.categories.length).toBeGreaterThan(3);
      expect(r.start.products.every((x: Product) => x.active)).toBe(true);
      expect(r.start).not.toHaveProperty('cash'); // pas d'accès à la caisse
      const bad = await login('rapide', 'faux');
      expect(bad.statusCode).toBe(401);
      expect(bad.json()).not.toHaveProperty('start');
    });

    it('suppression : refusée si la matière première sert encore ou a déjà servi à une vente', async () => {
      const a = api(ctx, 'admin');
      expect((await a.del(`/categories/${lait.id}`)).statusCode).toBe(409);
      const body = { sku: 'L1', name: 'Latte', price: 4500 };
      await a.put(`/products/${latte.id}`, { ...body, categories: [{ categoryId: cafe.id, quantity: 18 }] });
      expect((await a.del(`/categories/${lait.id}`)).json().error.message).toContain('ventes');
      const k = await cat({ name: 'Erreur', unit: 'g', stock: 10 });
      expect((await a.del(`/categories/${k.id}`)).statusCode).toBe(200);
    });
  });

  describe('autorisations par utilisateur', () => {
    it('l’administrateur choisit ce que le compte peut faire ; contrôlé par le serveur', async () => {
      const a = api(ctx, 'admin');
      const grants: Permission[] = ['stock.write', 'reports.read'];
      const u = (await a.post('/users', { username: 'stock1', displayName: 'Stock', role: 'caissier', password: 'secret12', permissions: grants })).json().user;
      expect(u.permissions).toEqual(['stock.read', 'stock.write', 'reports.read']); // « voir » ajouté avec « modifier »
      const login = async () => (await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'stock1', password: 'secret12' } })).json().token;
      const as = async (token: string, method: 'GET' | 'POST', url: string, payload?: object) =>
        (await ctx.app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } })).statusCode;
      const t = await login();
      expect(await as(t, 'GET', '/stock/movements')).toBe(200);
      expect(await as(t, 'GET', '/reports/revenue?from=2026-01-01&to=2026-01-31')).toBe(200);
      expect(await as(t, 'GET', '/sales')).toBe(403);
      expect(await as(t, 'GET', '/cash/current')).toBe(403);
      expect(await as(t, 'POST', '/sales', {})).toBe(403);
      expect(await as(t, 'GET', '/users')).toBe(403);
      expect(await as(t, 'GET', '/hr/employees')).toBe(403);
      expect(await as(t, 'GET', '/hr/board')).toBe(200);
      // Changement : effet immédiat, la session ouverte est fermée.
      await a.put(`/users/${u.id}`, { permissions: ['sale.read'] });
      expect(await as(t, 'GET', '/stock/movements')).toBe(401);
      const t2 = await login();
      expect(await as(t2, 'GET', '/sales')).toBe(200);
      expect(await as(t2, 'GET', '/stock/movements')).toBe(403);
      // Même liste : session conservée. null : retour aux droits du rôle.
      await a.put(`/users/${u.id}`, { permissions: ['sale.read'], displayName: 'Stock 2' });
      expect(await as(t2, 'GET', '/sales')).toBe(200);
      expect((await a.put(`/users/${u.id}`, { permissions: null })).json().user.permissions).toBeNull();
    });

    it('la gestion des comptes ne peut pas être déléguée', async () => {
      const r = await api(ctx, 'admin').post('/users', { username: 'pirate', displayName: 'X', role: 'caissier', password: 'secret12', permissions: ['users.manage'] });
      expect(r.statusCode).toBe(400);
    });
  });

  describe('personnel', () => {
    const board = async (id: number) => ((await api(ctx, 'admin').get('/hr/board')).json().employees as BoardEmployee[]).find((e) => e.id === id)!;
    const create = async (body: object) => (await api(ctx, 'admin').post('/hr/employees', body)).json().employee;
    const past = (month: string, day: string, time: string) => `${month}-${day}T${time}:00+01:00`;

    it('pointage avec code personnel : arrivée, départ, doublons et code erroné refusés', async () => {
      const c = api(ctx, 'caissier');
      const e = await create({ name: 'Sami', position: 'Barista', pin: '4821', payRate: 6000, phone: '20 000 000' });
      expect(e).toMatchObject({ hasPin: true, payRate: 6000 });
      expect(JSON.stringify(e)).not.toContain('$2');
      expect((await c.get('/hr/employees')).statusCode).toBe(403);
      // Le tableau visible par tous ne contient ni salaire ni téléphone.
      const seen = JSON.stringify((await c.get('/hr/board')).json());
      expect(seen).toContain('Sami');
      expect(seen).not.toMatch(/6000|20 000 000/);

      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '0000' })).json().error.message).toContain('incorrect');
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in' })).statusCode).toBe(400);
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'out', pin: '4821' })).statusCode).toBe(409);
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '4821' })).statusCode).toBe(200);
      expect((await board(e.id)).openSince).not.toBeNull();
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '4821' })).statusCode).toBe(409);
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'out', pin: '4821' })).statusCode).toBe(200);
      expect((await board(e.id)).openSince).toBeNull();
    });

    it('fiche rattachée à un compte : nom du compte, une seule fiche, suit le renommage, reste après suppression du compte', async () => {
      const a = api(ctx, 'admin');
      const u = (await a.post('/users', { username: 'lina', displayName: 'Lina B', role: 'caissier', password: 'secret12' })).json().user;
      const accounts = async () => (await a.get('/hr/accounts')).json().accounts as HrAccount[];
      expect((await accounts()).find((x) => x.id === u.id)).toEqual({ id: u.id, displayName: 'Lina B', username: 'lina', role: 'caissier', employeeId: null });
      expect((await api(ctx, 'caissier').get('/hr/accounts')).statusCode).toBe(403);
      const e = await create({ name: 'peu importe', userId: u.id, position: 'Serveuse' });
      expect(e).toMatchObject({ name: 'Lina B', userId: u.id, username: 'lina' });
      expect((await accounts()).find((x) => x.id === u.id)!.employeeId).toBe(e.id);
      expect((await a.post('/hr/employees', { name: 'X', userId: u.id })).json().error.message).toContain('déjà une fiche');
      expect((await a.post('/hr/employees', { name: 'X', userId: 999_999 })).statusCode).toBe(400);
      await a.put(`/users/${u.id}`, { displayName: 'Lina Ben Ali' });
      expect((await board(e.id)).name).toBe('Lina Ben Ali');
      // Modification sans parler du compte : toujours rattachée.
      expect((await a.put(`/hr/employees/${e.id}`, { name: 'autre', position: 'Barista' })).json().employee).toMatchObject({ name: 'Lina Ben Ali', userId: u.id, position: 'Barista' });
      expect((await a.del(`/users/${u.id}`)).statusCode).toBe(200);
      expect((await a.get('/hr/employees')).json().employees.find((x: { id: number }) => x.id === e.id)).toMatchObject({ name: 'Lina Ben Ali', userId: null, username: null });
    });

    it('cinq codes erronés, même simultanés : blocage, y compris du bon code ; nouveau code : débloqué', async () => {
      const c = api(ctx, 'caissier');
      const e = await create({ name: 'Test code', pin: '1234' });
      const tries = await Promise.all(Array.from({ length: 12 }, () => c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '9999' })));
      expect(tries.filter((r) => r.statusCode === 400).length).toBe(5);
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '1234' })).json().error.message).toContain('Trop de codes');
      await api(ctx, 'admin').put(`/hr/employees/${e.id}`, { name: 'Test code', pin: '5678' });
      expect((await c.post('/hr/clock', { employeeId: e.id, action: 'in', pin: '5678' })).statusCode).toBe(200);
    });

    it('départ oublié : 0 heure comptée, nouvelle arrivée possible, puis corrigé par le responsable', async () => {
      const a = api(ctx, 'admin');
      const e = await create({ name: 'Oubli' });
      const { rows: [t] } = await ctx.pool.query(`INSERT INTO time_entries (employee_id, clock_in) VALUES ($1, now() - interval '20 hours') RETURNING id, clock_in`, [e.id]);
      expect(await board(e.id)).toMatchObject({ openSince: null, todayMinutes: 0 });
      expect((await board(e.id)).forgottenSince).not.toBeNull();
      expect((await a.post('/hr/clock', { employeeId: e.id, action: 'out' })).json().error.message).toContain('oublié');
      expect((await a.post('/hr/clock', { employeeId: e.id, action: 'in' })).statusCode).toBe(200);
      const start = new Date(t.clock_in).getTime();
      const fixed = await a.put(`/hr/entries/${t.id}`, { employeeId: e.id, clockIn: new Date(start).toISOString(), clockOut: new Date(start + 8 * 3600_000).toISOString() });
      // 8 h de présence, moins la pause de midi si elle tombe dedans.
      const worked = workedMinutes(new Date(start).toISOString(), new Date(start + 8 * 3600_000).toISOString(), DEFAULT_SCHEDULE).minutes;
      expect(fixed.json().entry).toMatchObject({ minutes: worked, forgotten: false, corrected: true });
      expect((await board(e.id)).forgottenSince).toBeNull();
    });

    it('récapitulatif du mois : heures, congés à cheval sur deux mois, estimation ; saisies incohérentes refusées', async () => {
      const a = api(ctx, 'admin');
      const m = '2026-03';
      const h = await create({ name: 'À l’heure', payType: 'heure', payRate: 5000 });
      const f = await create({ name: 'Au mois', payType: 'mois', payRate: 900_000 });
      const entry = (employeeId: number, d1: string, t1: string, d2: string, t2: string) => a.post('/hr/entries', { employeeId, clockIn: past(m, d1, t1), clockOut: past(m, d2, t2) });
      expect((await entry(h.id, '02', '08:00', '02', '12:00')).statusCode).toBe(201);
      expect((await entry(h.id, '02', '13:00', '02', '16:30')).statusCode).toBe(201); // même jour : 1 jour travaillé ; pause 13 h → 14 h non comptée
      expect((await entry(h.id, '31', '20:00', '31', '23:45')).statusCode).toBe(201); // reste en mars, heure de Tunis
      expect((await entry(h.id, '02', '11:00', '02', '14:00')).statusCode).toBe(409);
      expect((await entry(h.id, '05', '12:00', '05', '08:00')).statusCode).toBe(400);
      expect((await a.post('/hr/entries', { employeeId: h.id, clockIn: new Date(Date.now() + 3600_000).toISOString(), clockOut: null })).statusCode).toBe(400);
      expect((await a.post('/hr/leaves', { employeeId: f.id, kind: 'conge', fromDay: '2026-03-30', toDay: '2026-04-03' })).statusCode).toBe(201);
      expect((await a.post('/hr/leaves', { employeeId: f.id, kind: 'maladie', fromDay: '2026-04-03', toDay: '2026-04-05' })).statusCode).toBe(409);
      const rows = (await a.get(`/hr/month?month=${m}`)).json().rows as MonthRow[];
      expect(rows.find((r) => r.employeeId === h.id)).toMatchObject({ daysWorked: 2, minutes: 615, estimate: 51_250 }); // 4 h + 2 h 30 + 3 h 45 = 10 h 15 × 5,000
      expect(rows.find((r) => r.employeeId === f.id)).toMatchObject({ daysWorked: 0, leaveDays: { conge: 2, maladie: 0, absence: 0 }, estimate: 900_000 });
      expect(((await a.get('/hr/month?month=2026-04')).json().rows as MonthRow[]).find((r) => r.employeeId === f.id)!.leaveDays.conge).toBe(3);
      expect((await a.get(`/hr/entries?month=${m}`)).json().entries.length).toBe(3);
      // Fiche avec historique : jamais supprimée. Fiche vide : supprimée.
      expect((await a.del(`/hr/employees/${h.id}`)).statusCode).toBe(409);
      const empty = await create({ name: 'Erreur de saisie' });
      expect((await a.del(`/hr/employees/${empty.id}`)).statusCode).toBe(200);
    });
  });
});
