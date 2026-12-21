import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { listAutoBackups, startLocal, type LocalServer } from '../src/local/index.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

/** Version installée, sans Internet : premier démarrage, vente, arrêt brutal, sauvegarde et restauration. */
describe('Caisse autonome', () => {
  const root = mkdtempSync(join(tmpdir(), 'jm-local-'));
  const catalogDir = join(root, 'catalogue');
  const start = (dir: string) => startLocal({ dir: join(root, dir), migrationsDir, catalogDir, createDb: (o) => PGlite.create(o) });
  let s: LocalServer;
  let token = '';
  const call = async (method: string, path: string, body?: unknown, srv = s) => {
    const r = await fetch(srv.url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const login = async (srv = s) => { token = (await call('POST', '/auth/login', { username: 'patron', password: 'secret-1' }, srv)).json.token; };
  const sell = (srv = s) => call('POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: 7, quantity: 1 }], discount: { type: 'none' }, payment: { method: 'especes', cashReceived: 5000 }, expectedTotal: 4500 }, srv);

  beforeAll(async () => {
    mkdirSync(join(catalogDir, 'photos'), { recursive: true });
    writeFileSync(join(catalogDir, 'photos', 'photo-seed.png'), PNG);
    writeFileSync(join(catalogDir, 'catalogue.json'), JSON.stringify({
      categories: [{ id: 3, name: 'Piments', sort_order: 1, color: 'gold' }],
      products: [{ id: 7, sku: 'A1', barcode: '0084001', name: 'Harissa', category_id: 3, price_millimes: 4500, stock: 10, track_stock: true, low_stock_threshold: 2, active: true, image_url: 'jm-photo://local/photo-seed.png', image_key: 'photo-seed.png', created_at: '2026-12-14T10:00:00Z', updated_at: '2026-12-14T10:00:00Z' }],
      shop: { shopName: 'Café Test', addressLines: ['Tunis'], phone: '', taxId: '', ticketFooter: 'Merci', cashierMaxDiscountPercent: 10 },
    }));
    s = await start('poste');
  });
  afterAll(async () => { await s.stop().catch(() => undefined); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

  it('premier démarrage : compte du propriétaire créé une seule fois, API limitée au poste', async () => {
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await s.needsOwner()).toBe(true);
    await expect(s.createOwner({ displayName: 'P', username: 'patron', password: '123' })).rejects.toThrow('6 caractères');
    await s.createOwner({ displayName: 'Patron', username: 'Patron', password: 'secret-1' });
    expect(await s.needsOwner()).toBe(false);
    await expect(s.createOwner({ displayName: 'X', username: 'intrus', password: 'secret-2' })).rejects.toThrow('existe déjà');
    await login();
    const p = (await call('GET', '/products/by-barcode/0084001')).json.product;
    expect(p).toMatchObject({ id: 7, price: 4500, stock: 10, imageUrl: 'jm-photo://local/photo-seed.png' });
    expect((await call('GET', '/settings')).json.settings.shopName).toBe('Café Test');
    expect(existsSync(join(s.photosDir, 'photo-seed.png'))).toBe(true);
  });

  it('création après le chargement du catalogue : les identifiants continuent sans conflit', async () => {
    expect((await call('POST', '/categories', { name: 'Cafés', color: 'ink' })).status).toBe(200);
    const photo = await fetch(s.url + '/photos', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' }, body: new Uint8Array(PNG) });
    const up = (await photo.json()) as any;
    const r = await call('POST', '/products', { sku: 'B1', name: 'Café', price: 2000, initialStock: 4, photoUploadId: up.uploadId });
    expect(r.status).toBe(200);
    expect(r.json.product.id).toBe(8);
    expect(r.json.product.imageUrl).toMatch(/^jm-photo:\/\/local\/photo-/);
  });

  it('arrêt brutal juste après une vente : la vente et le stock sont conservés', async () => {
    expect((await call('POST', '/cash/open', { openingFloat: 100_000 })).status).toBe(201);
    expect((await sell()).status).toBe(201);
    // Copie du disque pendant que la caisse tourne : exactement l'état laissé par une coupure de courant.
    cpSync(join(root, 'poste'), join(root, 'coupure'), { recursive: true, filter: (p) => !p.endsWith('postmaster.pid') });
    const after = await start('coupure');
    try {
      await login(after);
      expect((await call('GET', '/products/by-barcode/0084001', undefined, after)).json.product.stock).toBe(9);
      expect((await call('GET', '/cash/current', undefined, after)).json.session).toMatchObject({ salesCount: 1, expectedCash: 104_500 });
      expect((await sell(after)).status).toBe(201);
    } finally {
      await after.stop();
    }
    await login();
  });

  it('sauvegarde complète puis restauration sur un autre poste vide', async () => {
    const file = join(root, 'cle-usb.jmsauv');
    await s.backupTo(file);
    const other = await start('autre-pc');
    try {
      await other.restoreFrom(file);
      await login(other);
      expect((await call('GET', '/products/by-barcode/0084001', undefined, other)).json.product.stock).toBe(9);
      expect((await call('GET', '/cash/current', undefined, other)).json.session.salesCount).toBe(1);
      expect(readdirSync(other.photosDir).length).toBe(2);
      // Les compteurs suivent : nouvelle vente et nouveau produit sans conflit d'identifiant.
      expect((await sell(other)).status).toBe(201);
      expect((await call('POST', '/products', { sku: 'C1', name: 'Thé', price: 1500 }, other)).json.product.id).toBe(9);
    } finally {
      await other.stop();
    }
    await login();
  });

  it('personnel et autorisations inclus dans la sauvegarde ; sauvegarde d’une version précédente acceptée', async () => {
    const e = (await call('POST', '/hr/employees', { name: 'Sami', pin: '4821', hiredOn: '2026-01-05' })).json.employee;
    expect((await call('POST', '/hr/clock', { employeeId: e.id, action: 'in' })).status).toBe(200);
    expect((await call('POST', '/users', { username: 'aide', displayName: 'Aide', role: 'caissier', password: 'secret-1', permissions: ['reports.read'] })).status).toBe(201);
    const card = (await call('POST', '/club/customers', { firstName: 'Amel', phone: '20 111 222', channels: ['sms'] })).json.found.customer;
    expect((await call('POST', `/club/customers/${card.id}/points`, { points: 120, note: 'Ancienne carte' })).status).toBe(200);
    const file = join(root, 'personnel.jmsauv');
    await s.backupTo(file);
    // Même fichier tel que l'écrivait la version précédente : ni tables du personnel, ni nouvelles colonnes.
    const bytes = readFileSync(file);
    const end = 12 + bytes.readUInt32LE(8);
    const d = JSON.parse(gunzipSync(bytes.subarray(12, end)).toString());
    d.migrations = d.migrations.filter((m: string) => !/^(00[567]|010)/.test(m));
    for (const t of ['employees', 'time_entries', 'leaves', 'product_categories']) delete d.tables[t];
    for (const r of d.tables.products) { delete r.unit; delete r.unit_quantity; }
    for (const t of ['categories', 'stock_movements']) for (const r of d.tables[t]) { delete r.unit; if (t === 'categories') { delete r.stock; delete r.low_stock_threshold; } else delete r.category_id; }
    for (const r of d.tables.users) delete r.permissions;
    // Avant le Club et les retours.
    for (const t of ['customers', 'customer_consents', 'sale_returns', 'sale_return_lines', 'club_points', 'club_tiers', 'club_rewards', 'campaigns', 'club_messages']) delete d.tables[t];
    for (const r of d.tables.sales) { delete r.customer_id; delete r.returned_millimes; delete r.refunded_millimes; }
    for (const r of d.tables.sale_lines) delete r.returned_quantity;
    const body = gzipSync(JSON.stringify(d));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    const old = join(root, 'ancienne.jmsauv');
    writeFileSync(old, Buffer.concat([bytes.subarray(0, 8), size, body, bytes.subarray(end)]));
    const other = await start('restaure');
    try {
      await other.restoreFrom(file);
      await login(other);
      expect((await call('GET', '/hr/board', undefined, other)).json.employees[0]).toMatchObject({ name: 'Sami', hasPin: true, openSince: expect.any(String) });
      expect((await call('GET', '/users', undefined, other)).json.users.find((u: any) => u.username === 'aide').permissions).toEqual(['reports.read']);
      const kept = (await call('POST', '/club/lookup', { phone: '20111222' }, other)).json.found.customer;
      expect(kept).toMatchObject({ firstName: 'Amel', balance: 120_000, channels: ['sms'] });
      expect((await call('GET', `/club/customers/${kept.id}`, undefined, other)).json.consents).toHaveLength(1);
      await other.restoreFrom(old);
      await login(other);
      expect((await call('GET', '/hr/board', undefined, other)).json.employees).toEqual([]);
      expect((await call('POST', '/club/lookup', { phone: '20111222' }, other)).json.found).toBeNull();
      expect((await call('GET', '/club/tiers', undefined, other)).json.tiers).toMatchObject([{ threshold: 300_000, days: 90 }]);
      expect((await call('GET', '/products/by-barcode/0084001', undefined, other)).json.product).toMatchObject({ stock: 9, unit: null, unitQuantity: 1 });
      // Avant les catégories multiples : chaque produit retrouve sa catégorie.
      const { products } = (await call('GET', '/products', undefined, other)).json;
      expect(products.some((x: any) => x.categoryId)).toBe(true);
      expect(products.every((x: any) => (x.categories[0]?.categoryId ?? null) === x.categoryId)).toBe(true);
      expect((await sell(other)).status).toBe(201);
    } finally {
      await other.stop();
    }
    await login();
  });

  it('fichier abîmé : restauration refusée, données intactes', async () => {
    const bytes = readFileSync(join(root, 'cle-usb.jmsauv'));
    const bad = join(root, 'abime.jmsauv');
    for (const b of [Buffer.from('bonjour'), bytes.subarray(0, bytes.length - 10), Buffer.concat([bytes.subarray(0, 40), Buffer.alloc(60), bytes.subarray(100)])]) {
      writeFileSync(bad, b);
      await expect(s.restoreFrom(bad)).rejects.toThrow(/sauvegarde/i);
    }
    expect((await call('GET', '/products/by-barcode/0084001')).json.product.stock).toBe(9);
  });

  it('redémarrage normal : données conservées, catalogue non rechargé, sauvegarde automatique créée', async () => {
    await s.stop();
    expect(listAutoBackups(join(root, 'poste')).length).toBeGreaterThan(0);
    s = await start('poste');
    expect(await s.needsOwner()).toBe(false);
    await login();
    expect((await call('GET', '/products')).json.products.length).toBe(2);
    expect((await call('GET', '/products/by-barcode/0084001')).json.product.stock).toBe(9);
  });
});
