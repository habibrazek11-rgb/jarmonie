import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Product, StockMovement } from '@jarmonie/shared';
import { api, LOCAL, setup, TEST_URL, type TestCtx } from './helpers.js';

const base = { sku: 'MIEL-250', name: 'Miel de thym', variant: '250 g', price: 15_000, trackStock: true, lowStockThreshold: 2 };

describe.skipIf(!TEST_URL && !LOCAL)('Prix d’achat, marge et familles', () => {
  let ctx: TestCtx;
  let id: number;
  beforeAll(async () => { ctx = await setup(); });
  afterAll(async () => { await ctx?.cleanup(); });

  it('enregistre prix d’achat, remise et famille ; la famille garde une seule orthographe', async () => {
    const a = api(ctx, 'admin');
    const r = await a.post('/products', { ...base, family: '  Miel ', purchasePrice: 10_000, purchaseDiscount: 1_000, initialStock: 4 });
    expect(r.statusCode).toBe(200);
    const p = r.json().product as Product;
    id = p.id;
    expect(p).toMatchObject({ family: 'Miel', purchasePrice: 10_000, purchaseDiscount: 1_000 });
    // « miel » rejoint la famille existante « Miel ».
    const other = (await a.post('/products', { ...base, sku: 'MIEL-500', variant: '500 g', family: 'miel' })).json().product as Product;
    expect(other.family).toBe('Miel');
    expect(other.purchasePrice).toBeNull();
  });

  it('refuse une remise supérieure au prix d’achat', async () => {
    const r = await api(ctx, 'admin').post('/products', { ...base, sku: 'X-1', purchasePrice: 1_000, purchaseDiscount: 2_000 });
    expect(r.statusCode).toBe(400);
  });

  it('une modification sans ces champs les garde ; null les efface', async () => {
    const a = api(ctx, 'admin');
    const kept = (await a.put(`/products/${id}`, { ...base, price: 16_000 })).json().product as Product;
    expect(kept).toMatchObject({ family: 'Miel', purchasePrice: 10_000, purchaseDiscount: 1_000, price: 16_000 });
    const cleared = (await a.put(`/products/${id}`, { ...base, family: null, purchasePrice: null })).json().product as Product;
    expect(cleared).toMatchObject({ family: null, purchasePrice: null, purchaseDiscount: 0 });
    await a.put(`/products/${id}`, { ...base, family: 'Miel', purchasePrice: 10_000, purchaseDiscount: 1_000 });
  });

  it('la recherche trouve les produits par leur famille', async () => {
    const list = (await api(ctx, 'caissier').get('/products?q=miel')).json().products as Product[];
    expect(list.map((p) => p.sku).sort()).toEqual(['MIEL-250', 'MIEL-500']);
  });

  it('les prix d’achat sont masqués pour le caissier', async () => {
    const list = (await api(ctx, 'caissier').get('/products')).json().products as Product[];
    expect(list.find((p) => p.id === id)).toMatchObject({ purchasePrice: null, purchaseDiscount: 0, family: 'Miel' });
    const moves = (await api(ctx, 'admin').get(`/stock/movements?productId=${id}`)).json().movements as StockMovement[];
    expect(moves[0]!.unitCost).toBe(9_000); // stock initial au prix d'achat net
  });

  it('réapprovisionnement : nouveau prix d’achat, prix de vente mis à jour, coût gardé dans l’historique', async () => {
    const a = api(ctx, 'admin');
    const r = await a.post('/stock/adjustments', {
      productId: id, mode: 'delta', value: 6, reason: 'reapprovisionnement', purchase: { price: 12_000, discount: 1_200, salePrice: 14_100 },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().product).toMatchObject({ stock: 10, purchasePrice: 12_000, purchaseDiscount: 1_200, price: 14_100 });
    const moves = (await a.get(`/stock/movements?productId=${id}`)).json().movements as StockMovement[];
    expect(moves[0]).toMatchObject({ reason: 'reapprovisionnement', delta: 6, unitCost: 10_800 });
    // Sans prix saisi : le coût de la fiche est noté.
    await a.post('/stock/adjustments', { productId: id, mode: 'delta', value: 1, reason: 'reapprovisionnement' });
    expect(((await a.get(`/stock/movements?productId=${id}`)).json().movements as StockMovement[])[0]!.unitCost).toBe(10_800);
    // Le caissier ne voit pas le coût des mouvements.
    const seen = (await api(ctx, 'caissier').get(`/stock/movements?productId=${id}`));
    if (seen.statusCode === 200) expect((seen.json().movements as StockMovement[]).every((m) => m.unitCost === null)).toBe(true);
  });

  it('un compte sans accès au catalogue ne peut pas changer le prix d’achat', async () => {
    const a = api(ctx, 'admin');
    await a.post('/users', { username: 'stock1', displayName: 'Magasinier', role: 'caissier', password: 'secret12', permissions: ['stock.read', 'stock.write'] });
    const token = (await ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'stock1', password: 'secret12' } })).json().token;
    const r = await ctx.app.inject({
      method: 'POST', url: '/stock/adjustments', headers: { authorization: `Bearer ${token}` },
      payload: { productId: id, mode: 'delta', value: 1, reason: 'reapprovisionnement', purchase: { price: 1 } },
    });
    expect(r.statusCode).toBe(403);
    // Sans prix d'achat, le réapprovisionnement reste permis, et la réponse ne montre pas le coût.
    const ok = await ctx.app.inject({
      method: 'POST', url: '/stock/adjustments', headers: { authorization: `Bearer ${token}` },
      payload: { productId: id, mode: 'delta', value: 1, reason: 'reapprovisionnement' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().product.purchasePrice).toBeNull();
  });

  it('familles : renommer, fusionner, retirer', async () => {
    const a = api(ctx, 'admin');
    await a.post('/products', { ...base, sku: 'EP-1', name: 'Cumin', variant: null, family: 'Épices' });
    expect((await a.post('/families/rename', { from: 'Miel', to: 'Miels' })).json().updated).toBe(2);
    // Vers une famille existante sous une autre casse : fusion dans son orthographe.
    expect((await a.post('/families/rename', { from: 'Miels', to: 'épices' })).json().updated).toBe(2);
    let list = (await a.get('/products?includeInactive=true')).json().products as Product[];
    expect(new Set(list.map((p) => p.family))).toEqual(new Set(['Épices']));
    expect((await a.post('/families/rename', { from: 'Épices', to: null })).json().updated).toBe(3);
    list = (await a.get('/products?includeInactive=true')).json().products as Product[];
    expect(list.every((p) => p.family === null)).toBe(true);
    expect((await a.post('/families/rename', { from: 'Inconnue', to: 'X' })).statusCode).toBe(404);
    expect((await api(ctx, 'caissier').post('/families/rename', { from: 'X', to: 'Y' })).statusCode).toBe(403);
  });
});
