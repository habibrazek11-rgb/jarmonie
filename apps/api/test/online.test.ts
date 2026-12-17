import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { readBackup } from '../src/local/backup.js';
import { importBackup } from '../src/local/import.js';
import { startLocal } from '../src/local/index.js';
import { setup, type TestCtx } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('Plusieurs postes sur le même serveur', () => {
  let ctx: TestCtx;
  const root = mkdtempSync(join(tmpdir(), 'jm-online-'));
  beforeAll(async () => { ctx = await setup(); });
  afterAll(async () => { await ctx.cleanup(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const req = (method: 'GET' | 'POST', url: string, payload?: object, token = ctx.tokens.admin) =>
    ctx.app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  const rev = async () => (await ctx.app.inject({ url: '/sync' })).json().rev as string;

  it('/sync : change après chaque enregistrement, jamais après une lecture, un refus ou une connexion', async () => {
    const a = await rev();
    await req('GET', '/products');
    await req('POST', '/categories', { name: '' });
    const login = await req('POST', '/auth/login', { username: 'admin', password: 'motdepasse' });
    expect(login.json().start.rev).toBe(a);
    expect(await rev()).toBe(a);
    expect((await req('POST', '/categories', { name: 'Glaces', color: 'ink' })).statusCode).toBe(200);
    expect(await rev()).not.toBe(a);
  });

  it('réponses compressées sur le serveur en ligne', async () => {
    const app = await buildApp({ pool: ctx.pool, jwtSecret: randomBytes(32).toString('hex'), compress: true });
    for (let i = 0; i < 12; i++) await req('POST', '/categories', { name: `Catégorie ${i}`, color: 'ink' });
    const token = (await app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'admin', password: 'motdepasse' } })).json().token;
    const r = await app.inject({ url: '/categories', headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip' } });
    expect(r.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(r.rawPayload).toString()).categories.length).toBeGreaterThan(12);
    expect((await app.inject({ url: '/categories', headers: { authorization: `Bearer ${token}` } })).json().categories.length).toBeGreaterThan(12);
    await app.close();
  });

  it('données d’un poste autonome mises en ligne : comptes, stocks, ventes et photos', async () => {
    const catalogDir = join(root, 'catalogue');
    mkdirSync(join(catalogDir, 'photos'), { recursive: true });
    writeFileSync(join(catalogDir, 'photos', 'photo-seed.png'), PNG);
    writeFileSync(join(catalogDir, 'catalogue.json'), JSON.stringify({
      categories: [{ id: 3, name: 'Piments', sort_order: 1, color: 'gold' }],
      products: [{ id: 7, sku: 'A1', name: 'Harissa', category_id: 3, price_millimes: 4500, stock: 10, track_stock: true, low_stock_threshold: 2, active: true, image_url: 'jm-photo://local/photo-seed.png', image_key: 'photo-seed.png', created_at: '2026-12-14T10:00:00Z', updated_at: '2026-12-14T10:00:00Z' }],
      shop: null,
    }));
    const pc = await startLocal({ dir: join(root, 'poste'), migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)), catalogDir, createDb: (o) => PGlite.create(o) });
    const file = join(root, 'poste.jmsauv');
    try {
      await pc.createOwner({ displayName: 'Patron', username: 'patron', password: 'secret-1' });
      const send = async (path: string, body: object, token = '') => (await fetch(pc.url + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json() as any;
      const { token } = await send('/auth/login', { username: 'patron', password: 'secret-1' });
      await send('/cash/open', { openingFloat: 0 }, token);
      const sold = await send('/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: 7, quantity: 2 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 9000 }, token);
      expect(sold.error).toBeUndefined();
      await pc.backupTo(file);
    } finally { await pc.stop(); }

    await ctx.pool.query(`INSERT INTO settings (key, value) VALUES ('app_release', '{"version":"9.0.0","fileKey":"secret"}')`);
    const r = await importBackup(ctx.pool, readBackup(readFileSync(file)), ctx.photos);
    expect(r).toEqual({ photos: 1, photosSkipped: 0 });
    // Les comptes du poste remplacent les anciens ; les sessions ouvertes sont fermées.
    expect((await req('GET', '/products')).statusCode).toBe(401);
    expect((await req('POST', '/auth/login', { username: 'admin', password: 'motdepasse' })).statusCode).toBe(401);
    const { token } = (await req('POST', '/auth/login', { username: 'patron', password: 'secret-1' })).json();
    const { products } = (await req('GET', '/products', undefined, token)).json();
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({ sku: 'A1', stock: 8, imageUrl: expect.stringMatching(/^data:image\/png/) });
    expect((await req('GET', '/sales', undefined, token)).json().sales).toHaveLength(1);
    // La version publiée de l'application survit à l'import ; elle n'est visible qu'une fois connecté.
    expect((await req('GET', '/app/latest', undefined, token)).json()).toEqual({ release: { version: '9.0.0' } });
    expect((await ctx.app.inject({ url: '/app/latest' })).statusCode).toBe(401);
    expect((await req('POST', '/categories', { name: 'Nouvelle', color: 'ink' }, token)).statusCode).toBe(200);
  });
});
