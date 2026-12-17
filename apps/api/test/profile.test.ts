import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Product } from '@jarmonie/shared';
import { api, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';
import { cleanupPhotos } from '../src/photos.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);

describe.skipIf(!TEST_URL)('Suppression de produit et profils', () => {
  let ctx: TestCtx;
  const mk = async (sku: string, extra: object = {}) =>
    (await api(ctx, 'admin').post('/products', { sku, name: `Produit ${sku}`, price: 2000, initialStock: 5, ...extra })).json().product as Product;
  const sell = (p: Product, quantity: number) => api(ctx, 'caissier').post('/sales', {
    idempotencyKey: uuid(), lines: [{ productId: p.id, quantity }], discount: { type: 'none' },
    payment: { method: 'especes', cashReceived: 100_000 }, expectedTotal: p.price * quantity,
  });
  beforeAll(async () => { ctx = await setup(); await api(ctx, 'admin').post('/cash/open', { openingFloat: 0 }); });
  afterAll(async () => { await ctx?.cleanup(); });

  it('supprime un produit jamais vendu avec ses mouvements et sa photo', async () => {
    const a = api(ctx, 'admin');
    const up = (await a.upload(PNG)).json();
    const p = await mk('DEL-1', { photoUploadId: up.uploadId });
    const { rows: [{ image_key: key }] } = await ctx.pool.query('SELECT image_key FROM products WHERE id = $1', [p.id]);
    expect((await api(ctx, 'caissier').del(`/products/${p.id}`)).statusCode).toBe(403);
    expect((await a.del(`/products/${p.id}`)).statusCode).toBe(200);
    expect((await ctx.pool.query('SELECT 1 FROM stock_movements WHERE product_id = $1', [p.id])).rowCount).toBe(0);
    await cleanupPhotos(ctx.pool, ctx.photos);
    expect(ctx.photos.files.has(key)).toBe(false);
    expect((await a.del(`/products/${p.id}`)).statusCode).toBe(404);
    expect((await sell(p, 1)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('refuse de supprimer un produit vendu, sans rien modifier, et donne ses ventes', async () => {
    const a = api(ctx, 'admin');
    const p = await mk('DEL-2');
    expect((await a.get(`/products/${p.id}/stats`)).json().stats).toEqual({ salesCount: 0, quantitySold: 0, amount: 0, lastSaleAt: null });
    expect((await sell(p, 2)).statusCode).toBe(201);
    expect((await sell(p, 1)).statusCode).toBe(201);
    const r = await a.del(`/products/${p.id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.message).toContain('déjà été vendu');
    expect((await ctx.pool.query('SELECT 1 FROM stock_movements WHERE product_id = $1', [p.id])).rowCount).toBe(3);
    expect((await a.get(`/products/${p.id}/stats`)).json().stats).toMatchObject({ salesCount: 2, quantitySold: 3, amount: 6000 });
    expect((await api(ctx, 'caissier').get(`/products/${p.id}/stats`)).statusCode).toBe(403);
    expect((await a.get('/products/999999/stats')).statusCode).toBe(404);
  });

  it('mon profil : activité, nom réservé à l’administrateur, mot de passe', async () => {
    const c = api(ctx, 'caissier');
    const login = (password: string) => ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'caisse1', password } });
    const other = (await login('motdepasse')).json().token as string;
    expect((await c.get('/auth/profile')).json().profile).toMatchObject({ salesCount: 2, salesToday: 2, openSessions: 2 });
    expect((await c.put('/auth/profile', { displayName: 'Autre nom' })).statusCode).toBe(403);
    expect((await c.put('/auth/profile', { newPassword: 'nouveau-mdp' })).statusCode).toBe(400);
    expect((await c.put('/auth/profile', { currentPassword: 'faux', newPassword: 'nouveau-mdp' })).statusCode).toBe(400);
    expect((await c.put('/auth/profile', { currentPassword: 'motdepasse', newPassword: 'abc' })).statusCode).toBe(400);

    const ok = await c.put('/auth/profile', { currentPassword: 'motdepasse', newPassword: 'nouveau-mdp' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).not.toContain('password');
    expect((await c.get('/auth/me')).statusCode).toBe(200); // session en cours conservée
    expect((await ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${other}` } })).statusCode).toBe(401);
    expect((await login('motdepasse')).statusCode).toBe(401);
    expect((await login('nouveau-mdp')).statusCode).toBe(200);

    expect((await api(ctx, 'admin').put('/auth/profile', { displayName: 'Nouvel Admin' })).json().user.displayName).toBe('Nouvel Admin');
  });
});
