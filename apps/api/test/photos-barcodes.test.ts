import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Category, Product } from '@jarmonie/shared';
import { api, setup, TEST_URL, uuid, type TestCtx } from './helpers.js';
import { cleanupPhotos, CUSTOM_ID_PREFIX } from '../src/photos.js';

const PNG = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
const JPEG = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)]);
const WEBP = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), randomBytes(200)]);

describe.skipIf(!TEST_URL)('Codes-barres et photos produits', () => {
  let ctx: TestCtx;
  let p1: Product;
  let p2: Product;
  const body = (p: Product, extra: object = {}) => ({
    sku: p.sku, barcode: p.barcode, name: p.name, variant: p.variant, categoryId: p.categoryId, price: p.price,
    trackStock: p.trackStock, lowStockThreshold: p.lowStockThreshold, active: p.active, ...extra,
  });

  beforeAll(async () => {
    ctx = await setup();
    const a = api(ctx, 'admin');
    p1 = (await a.post('/products', { sku: 'JM-901', barcode: '0012345678905', name: 'Zrir', variant: '200 g', price: 9000, initialStock: 4 })).json().product;
    p2 = (await a.post('/products', { sku: 'JM-902', barcode: '84009020', name: 'Bsissa', variant: '500 g', price: 12000, initialStock: 4 })).json().product;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  describe('codes-barres', () => {
    it('conserve les zéros initiaux et retrouve le produit par correspondance exacte', async () => {
      expect(p1.barcode).toBe('0012345678905');
      const r = await api(ctx, 'caissier').get('/products/by-barcode/0012345678905');
      expect(r.json().product.id).toBe(p1.id);
      // Sans les zéros : ce n'est pas le même code.
      const miss = await api(ctx, 'caissier').get('/products/by-barcode/12345678905');
      expect(miss.statusCode).toBe(404);
      expect(miss.json().error.message).toContain('Code-barres inconnu');
      // La référence interne n'est pas un code-barres.
      expect((await api(ctx, 'caissier').get('/products/by-barcode/JM-901')).statusCode).toBe(404);
    });

    it('refuse un code-barres déjà attribué à un autre article, en nommant cet article', async () => {
      const r = await api(ctx, 'admin').put(`/products/${p2.id}`, body(p2, { barcode: '0012345678905' }));
      expect(r.statusCode).toBe(409);
      expect(r.json().error.message).toBe('Code-barres 0012345678905 déjà utilisé par « Zrir 200 g (JM-901) ».');
      const c = await api(ctx, 'admin').post('/products', { sku: 'JM-903', barcode: '0012345678905', name: 'Doublon', price: 1000 });
      expect(c.statusCode).toBe(409);
    });

    it('refuse les espaces et caractères de contrôle, retire les espaces autour', async () => {
      expect((await api(ctx, 'admin').post('/products', { sku: 'JM-904', barcode: '8400 9040', name: 'X', price: 1000 })).statusCode).toBe(400);
      const ok = await api(ctx, 'admin').post('/products', { sku: 'JM-905', barcode: '  84009050 ', name: 'Y', price: 1000 });
      expect(ok.json().product.barcode).toBe('84009050');
    });
  });

  describe('photos', () => {
    it('seul un utilisateur autorisé à modifier le catalogue peut envoyer une photo', async () => {
      const r = await api(ctx, 'caissier').upload(PNG());
      expect(r.statusCode).toBe(403);
      const anon = await ctx.app.inject({ method: 'POST', url: '/photos', headers: { 'content-type': 'image/png' }, payload: PNG() });
      expect(anon.statusCode).toBe(401);
      expect(ctx.photos.files.size).toBe(0);
    });

    it('accepte JPEG, PNG et WebP ; refuse un autre contenu, un type mensonger et plus de 5 Mo', async () => {
      const a = api(ctx, 'admin');
      for (const [bytes, type] of [[JPEG(), 'image/jpeg'], [PNG(), 'image/png'], [WEBP(), 'image/webp']] as const) {
        const r = await a.upload(bytes, type);
        expect(r.statusCode).toBe(201);
        expect(r.json().mime).toBe(type);
      }
      expect((await a.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png')).json().error.message).toContain('JPEG, PNG ou WebP');
      expect((await a.upload(Buffer.from('GIF89a......'), 'image/gif')).statusCode).toBe(415);
      expect((await a.upload(JPEG(), 'image/png')).json().error.message).toContain('ne correspond pas');
      const big = await a.upload(Buffer.concat([PNG(), Buffer.alloc(5 * 1024 * 1024)]));
      expect(big.statusCode).toBe(413);
      expect(big.json().error.message).toBe('Photo trop lourde : 5 Mo maximum.');
    });

    it('échec du stockage : message clair, rien n’est associé', async () => {
      ctx.photoFailure.next = true;
      const r = await api(ctx, 'admin').upload(PNG());
      expect(r.statusCode).toBe(502);
      expect(r.json().error.code).toBe('UPLOAD_FAILED');
      const { rows } = await ctx.pool.query(`SELECT count(*)::int n FROM photo_uploads WHERE status = 'failed'`);
      expect(rows[0].n).toBe(1);
    });

    it('associe la photo à l’enregistrement, puis la remplace sans perdre l’ancienne avant validation', async () => {
      const a = api(ctx, 'admin');
      const first = (await a.upload(PNG())).json();
      const saved = (await a.put(`/products/${p1.id}`, body(p1, { photoUploadId: first.uploadId }))).json().product as Product;
      expect(saved.imageUrl).toBe(first.url);
      const { rows: [k1] } = await ctx.pool.query(`SELECT image_key FROM products WHERE id = $1`, [p1.id]);

      // Un téléversement ne sert qu'une fois.
      const reuse = await a.put(`/products/${p2.id}`, body(p2, { photoUploadId: first.uploadId }));
      expect(reuse.statusCode).toBe(400);

      // Remplacement dont l'enregistrement échoue (code-barres en double) : l'ancienne photo reste, rien n'est supprimé.
      const second = (await a.upload(JPEG(), 'image/jpeg')).json();
      const failed = await a.put(`/products/${p1.id}`, body(p1, { barcode: '84009020', photoUploadId: second.uploadId }));
      expect(failed.statusCode).toBe(409);
      const still = (await a.get('/products/by-barcode/0012345678905')).json().product as Product;
      expect(still.imageUrl).toBe(first.url);
      expect((await ctx.pool.query(`SELECT 1 FROM photo_deletions`)).rowCount).toBe(0);
      expect(ctx.photos.files.has(k1.image_key)).toBe(true);

      // Remplacement validé : nouvelle photo affichée, ancienne supprimée du stockage.
      const ok = (await a.put(`/products/${p1.id}`, body(p1, { photoUploadId: second.uploadId }))).json().product as Product;
      expect(ok.imageUrl).toBe(second.url);
      await cleanupPhotos(ctx.pool, ctx.photos);
      expect(ctx.photos.files.has(k1.image_key)).toBe(false);
      expect(ctx.photos.deleted).toContain(k1.image_key);
    });

    it('matière première : photo à la création, conservée, remplacée, retirée, puis supprimée avec la matière première', async () => {
      const a = api(ctx, 'admin');
      const keyOf = async (id: number) => (await ctx.pool.query(`SELECT image_key FROM categories WHERE id = $1`, [id])).rows[0].image_key as string;
      const up = async () => (await a.upload(PNG())).json() as { uploadId: string; url: string };
      const base = { name: 'Avec photo', color: 'gold', active: true };

      const first = await up();
      const cat = (await a.post('/categories', { ...base, photoUploadId: first.uploadId })).json().category as Category;
      expect(cat.imageUrl).toBe(first.url);
      const k1 = await keyOf(cat.id);

      // Enregistrement sans changement de photo : conservée, y compris par le nettoyage des orphelins.
      expect((await a.put(`/categories/${cat.id}`, base)).json().category.imageUrl).toBe(first.url);
      ctx.photos.files.get(k1)!.uploadedAt = Date.now() - 48 * 3600_000;
      await ctx.pool.query(`INSERT INTO photo_deletions (file_key, reason) VALUES ($1, 'test')`, [k1]);
      await cleanupPhotos(ctx.pool, ctx.photos, { orphans: true });
      expect(ctx.photos.files.has(k1)).toBe(true);

      // Création refusée (nom en double) : la photo envoyée reste utilisable.
      const second = await up();
      expect((await a.post('/categories', { ...base, photoUploadId: second.uploadId })).statusCode).toBe(409);
      expect((await a.put(`/categories/${cat.id}`, { ...base, photoUploadId: second.uploadId })).json().category.imageUrl).toBe(second.url);
      const k2 = await keyOf(cat.id);
      await cleanupPhotos(ctx.pool, ctx.photos);
      expect(ctx.photos.files.has(k1)).toBe(false);
      expect(ctx.photos.files.has(k2)).toBe(true);

      expect((await a.put(`/categories/${cat.id}`, { ...base, removePhoto: true })).json().category.imageUrl).toBeNull();
      const third = await up();
      await a.put(`/categories/${cat.id}`, { ...base, photoUploadId: third.uploadId });
      const k3 = await keyOf(cat.id);
      expect((await a.del(`/categories/${cat.id}`)).statusCode).toBe(200);
      await cleanupPhotos(ctx.pool, ctx.photos);
      expect(ctx.photos.files.has(k2)).toBe(false);
      expect(ctx.photos.files.has(k3)).toBe(false);
    });

    it('refuse un téléversement appartenant à un autre utilisateur', async () => {
      const { rows: [u] } = await ctx.pool.query(`SELECT id FROM users WHERE username = 'caisse1'`);
      const id = uuid();
      await ctx.pool.query(
        `INSERT INTO photo_uploads (id, user_id, status, mime, size_bytes, file_key, url) VALUES ($1,$2,'uploaded','image/png',10,'mem_autre','data:image/png;base64,AA==')`,
        [id, u.id],
      );
      const r = await api(ctx, 'admin').put(`/products/${p2.id}`, body(p2, { photoUploadId: id }));
      expect(r.statusCode).toBe(400);
      expect(r.json().error.message).toContain('autre utilisateur');
    });

    it('retire une photo, puis nettoie les envois abandonnés et les fichiers orphelins', async () => {
      const a = api(ctx, 'admin');
      const { rows: [k] } = await ctx.pool.query(`SELECT image_key FROM products WHERE id = $1`, [p1.id]);
      const removed = (await a.put(`/products/${p1.id}`, body(p1, { removePhoto: true }))).json().product as Product;
      expect(removed.imageUrl).toBeNull();

      // Envoi jamais associé depuis plus de 24 h.
      const lost = (await a.upload(PNG())).json();
      await ctx.pool.query(`UPDATE photo_uploads SET created_at = now() - interval '25 hours' WHERE id = $1`, [lost.uploadId]);
      const { rows: [lk] } = await ctx.pool.query(`SELECT file_key FROM photo_uploads WHERE id = $1`, [lost.uploadId]);
      // Fichier présent sur le stockage mais inconnu de la base (coupure entre l'envoi et l'enregistrement).
      ctx.photos.files.set('mem_orphan', { key: 'mem_orphan', customId: CUSTOM_ID_PREFIX + uuid(), uploadedAt: Date.now() - 48 * 3600_000, url: 'data:,' });
      // Fichier d'une autre application UploadThing : jamais touché.
      ctx.photos.files.set('mem_tiers', { key: 'mem_tiers', customId: null, uploadedAt: Date.now() - 48 * 3600_000, url: 'data:,' });

      const r = await cleanupPhotos(ctx.pool, ctx.photos, { orphans: true });
      expect(r.failed).toBe(0);
      for (const key of [k.image_key, lk.file_key, 'mem_orphan']) expect(ctx.photos.files.has(key)).toBe(false);
      expect(ctx.photos.files.has('mem_tiers')).toBe(true);
      expect((await a.put(`/products/${p2.id}`, body(p2, { photoUploadId: lost.uploadId }))).statusCode).toBe(400);
      // La photo affichée par un produit n'est jamais supprimée.
      const kept = (await a.upload(PNG())).json();
      await a.put(`/products/${p2.id}`, body(p2, { photoUploadId: kept.uploadId }));
      await cleanupPhotos(ctx.pool, ctx.photos, { orphans: true });
      const { rows: [k2] } = await ctx.pool.query(`SELECT image_key FROM products WHERE id = $1`, [p2.id]);
      expect(ctx.photos.files.has(k2.image_key)).toBe(true);
    });
  });
});
