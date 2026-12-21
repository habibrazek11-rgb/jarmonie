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

  it('historique : un caissier ne voit que ses propres ventes, liste, totaux et tickets', async () => {
    const p = await mk('HIST-1');
    const byAdmin = await api(ctx, 'admin').post('/sales', {
      idempotencyKey: uuid(), lines: [{ productId: p.id, quantity: 1 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 2000,
    });
    expect(byAdmin.statusCode).toBe(201);
    const hidden = byAdmin.json().sale;
    const c = (await api(ctx, 'caissier').get('/sales')).json();
    expect(c.sales).toHaveLength(2);
    expect(c.sales.every((s: any) => s.cashierName === 'Caissier Test')).toBe(true);
    expect(c.summary).toEqual({ count: 2, total: 6000, cash: 6000, card: 0, refunded: 0 });
    expect((await api(ctx, 'caissier').get(`/sales?q=${hidden.ticketNumber}`)).json().sales).toEqual([]);
    expect((await api(ctx, 'caissier').get(`/sales/${hidden.id}`)).statusCode).toBe(404);
    expect((await api(ctx, 'caissier').get(`/sales/${c.sales[0].id}`)).statusCode).toBe(200);
    const all = (await api(ctx, 'admin').get('/sales')).json();
    expect(all.summary).toMatchObject({ count: 3, total: 8000 });
    expect((await api(ctx, 'admin').get(`/sales/${c.sales[0].id}`)).statusCode).toBe(200);
  });

  it('identifiant : majuscules conservées, connexion dans les deux écritures, jamais deux comptes pour le même nom', async () => {
    const a = api(ctx, 'admin');
    const login = (username: string) => ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username, password: 'secret-1' } });
    const r = await a.post('/users', { username: 'Sami.TRABELSI', displayName: 'Sami', role: 'caissier', password: 'secret-1' });
    expect(r.statusCode).toBe(201);
    expect(r.json().user.username).toBe('Sami.TRABELSI');
    for (const u of ['Sami.TRABELSI', 'sami.trabelsi', 'SAMI.TRABELSI ']) expect((await login(u)).statusCode).toBe(200);
    expect((await a.post('/users', { username: 'sami.trabelsi', displayName: 'X', role: 'caissier', password: 'secret-1' })).statusCode).toBe(409);
    expect((await a.put(`/users/${r.json().user.id}`, { username: 'SAMI' })).json().user.username).toBe('SAMI');
    expect((await login('sami')).statusCode).toBe(200);
    expect((await a.post('/users', { username: 'Été', displayName: 'X', role: 'caissier', password: 'secret-1' })).statusCode).toBe(400);
  });

  it('mon profil : activité ; nom et mot de passe réservés à l’administrateur', async () => {
    const c = api(ctx, 'caissier');
    const a = api(ctx, 'admin');
    const login = (username: string, password: string) => ctx.app.inject({ method: 'POST', url: '/auth/login', payload: { username, password } });
    expect((await c.get('/auth/profile')).json().profile).toMatchObject({ salesCount: 2, salesToday: 2, openSessions: 1 });
    expect((await c.put('/auth/profile', { displayName: 'Autre nom' })).statusCode).toBe(403);
    expect((await c.put('/auth/profile', { currentPassword: 'motdepasse', newPassword: 'nouveau-mdp' })).statusCode).toBe(403);
    expect((await login('caisse1', 'motdepasse')).statusCode).toBe(200);

    const other = (await login('admin', 'motdepasse')).json().token as string;
    expect((await a.put('/auth/profile', { newPassword: 'nouveau-mdp' })).statusCode).toBe(400);
    expect((await a.put('/auth/profile', { currentPassword: 'faux', newPassword: 'nouveau-mdp' })).statusCode).toBe(400);
    expect((await a.put('/auth/profile', { currentPassword: 'motdepasse', newPassword: 'abc' })).statusCode).toBe(400);
    const ok = await a.put('/auth/profile', { currentPassword: 'motdepasse', newPassword: 'nouveau-mdp' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).not.toContain('password');
    expect((await a.get('/auth/me')).statusCode).toBe(200); // session en cours conservée
    expect((await ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${other}` } })).statusCode).toBe(401);
    expect((await login('admin', 'motdepasse')).statusCode).toBe(401);
    expect((await login('admin', 'nouveau-mdp')).statusCode).toBe(200);
    expect((await a.put('/auth/profile', { displayName: 'Nouvel Admin' })).json().user.displayName).toBe('Nouvel Admin');

    // L'administrateur change le mot de passe d'un caissier.
    const { users } = (await a.get('/users')).json();
    const id = users.find((u: any) => u.username === 'caisse1').id;
    expect((await a.put(`/users/${id}`, { password: 'choisi-par-admin' })).statusCode).toBe(200);
    expect((await login('caisse1', 'motdepasse')).statusCode).toBe(401);
    expect((await login('caisse1', 'choisi-par-admin')).statusCode).toBe(200);
  });
});
