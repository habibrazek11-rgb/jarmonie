import { randomUUID } from 'node:crypto';
import { UTApi, UTFile } from 'uploadthing/server';
import type { Pool, PoolClient } from './db.js';
import { ApiError } from './errors.js';

/** 5 Mo par image (limite demandée), vérifiée par le client, par Fastify et ici. */
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];
/** Un téléversement non associé (produit ou catégorie) dans ce délai est considéré comme abandonné. */
export const ABANDON_AFTER_HOURS = 24;
/** Préfixe des identifiants personnalisés : distingue nos fichiers des autres fichiers de l'application UploadThing. */
export const CUSTOM_ID_PREFIX = 'jm-photo-';

export interface StoredPhoto { key: string; url: string }
export interface RemoteFile { key: string; customId: string | null; uploadedAt: number }

/** Stockage des photos. Le jeton UploadThing ne quitte jamais le serveur. */
export interface PhotoStorage {
  readonly name: string;
  upload(bytes: Buffer, fileName: string, mime: PhotoType, customId: string): Promise<StoredPhoto>;
  delete(keys: string[]): Promise<void>;
  /** Liste les fichiers distants (nettoyage des fichiers orphelins). */
  list?(): Promise<RemoteFile[]>;
}

/** Le compte de stockage n'a plus d'espace : réessayer ne sert à rien tant qu'il n'est pas libéré. */
export class StorageFullError extends Error {}

/** Stockage UploadThing (SDK uploadthing v7, UTApi côté serveur). */
export function uploadThingStorage(token: string): PhotoStorage {
  const utapi = new UTApi({ token });
  return {
    name: 'uploadthing',
    async upload(bytes, fileName, mime, customId) {
      const file = new UTFile([new Uint8Array(bytes)], fileName, { type: mime, customId });
      const res = await utapi.uploadFiles(file, { acl: 'public-read', contentDisposition: 'inline' });
      if (res.error || !res.data) {
        // Le SDK ne transmet pas le motif « Storage quota exceeded » : limitBytes est l'espace restant, négatif si dépassé.
        const usage = await utapi.getUsageInfo().catch(() => null);
        if (usage && usage.limitBytes <= 0) throw new StorageFullError('Quota UploadThing dépassé');
        throw new Error(res.error?.message ?? 'Téléversement refusé par UploadThing');
      }
      return { key: res.data.key, url: res.data.ufsUrl };
    },
    async delete(keys) {
      if (!keys.length) return;
      const r = await utapi.deleteFiles(keys);
      if (!r.success) throw new Error('Suppression refusée par UploadThing');
    },
    async list() {
      const out: RemoteFile[] = [];
      for (let offset = 0; ; offset += 500) {
        const r = await utapi.listFiles({ limit: 500, offset });
        out.push(...r.files.map((f) => ({ key: f.key, customId: f.customId, uploadedAt: f.uploadedAt })));
        if (!r.hasMore) return out;
      }
    },
  };
}

/**
 * Stockage en mémoire, réservé aux tests automatisés (PHOTO_STORAGE=memory, refusé en production).
 * Les images sont rendues sous forme d'URL data:, autorisée par la CSP de l'application.
 */
export function memoryStorage(opts: { failNext?: () => boolean } = {}): PhotoStorage & { files: Map<string, RemoteFile & { url: string }>; deleted: string[] } {
  const files = new Map<string, RemoteFile & { url: string }>();
  const deleted: string[] = [];
  return {
    name: 'memory', files, deleted,
    async upload(bytes, _name, mime, customId) {
      if (opts.failNext?.()) throw new Error('Stockage indisponible (simulation)');
      const key = `mem_${randomUUID()}`;
      const url = `data:${mime};base64,${bytes.toString('base64')}`;
      files.set(key, { key, customId, uploadedAt: Date.now(), url });
      return { key, url };
    },
    async delete(keys) { for (const k of keys) { files.delete(k); deleted.push(k); } },
    async list() { return [...files.values()]; },
  };
}

/** Choisit le stockage d'après l'environnement du serveur. */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): PhotoStorage | null {
  if (env.PHOTO_STORAGE === 'memory') {
    if (env.NODE_ENV === 'production') throw new Error('PHOTO_STORAGE=memory est interdit en production.');
    return memoryStorage();
  }
  const token = env.UPLOADTHING_TOKEN?.trim();
  // La valeur d'exemple de .env.example n'est pas un jeton : photos désactivées plutôt qu'en échec.
  return token && token !== 'valeur-fictive-a-remplacer' ? uploadThingStorage(token) : null;
}

/** Type réel d'après la signature du fichier (le type annoncé par le client ne suffit pas). */
export function sniffImage(b: Buffer): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const EXT: Record<PhotoType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Reçoit une image d'un utilisateur autorisé, la vérifie, l'envoie au stockage et l'enregistre. */
export async function receivePhoto(pool: Pool, storage: PhotoStorage, userId: number, declared: string | undefined, bytes: Buffer) {
  if (!bytes.length) throw new ApiError('VALIDATION', 'Fichier vide.');
  if (bytes.length > PHOTO_MAX_BYTES) throw new ApiError('VALIDATION', 'Photo trop lourde : 5 Mo maximum.');
  const mime = sniffImage(bytes);
  if (!mime) throw new ApiError('VALIDATION', 'Format non pris en charge : utilisez une image JPEG, PNG ou WebP.');
  if (declared && declared !== mime && !(declared === 'image/jpg' && mime === 'image/jpeg')) {
    throw new ApiError('VALIDATION', 'Le contenu du fichier ne correspond pas à son type annoncé.');
  }
  const id = randomUUID();
  await pool.query(`INSERT INTO photo_uploads (id, user_id, status, mime, size_bytes) VALUES ($1,$2,'uploading',$3,$4)`, [id, userId, mime, bytes.length]);
  let stored: StoredPhoto;
  try {
    stored = await storage.upload(bytes, `photo-${id}.${EXT[mime]}`, mime, CUSTOM_ID_PREFIX + id);
  } catch (e) {
    await pool.query(`UPDATE photo_uploads SET status = 'failed' WHERE id = $1`, [id]);
    console.warn(`[photos] envoi ${id} refusé par le stockage : ${(e as Error).message}`);
    if (e instanceof StorageFullError) throw new ApiError('UPLOAD_FAILED', 'Espace de stockage des photos plein (UploadThing) : libérez de l’espace ou changez de compte.');
    throw new ApiError('UPLOAD_FAILED', 'Envoi de la photo impossible : le service de stockage n’a pas répondu. Réessayez.');
  }
  await pool.query(`UPDATE photo_uploads SET status = 'uploaded', file_key = $2, url = $3 WHERE id = $1`, [id, stored.key, stored.url]);
  return { uploadId: id, url: stored.url, size: bytes.length, mime };
}

/** Fiche portant une photo. Les noms SQL viennent uniquement de cette table, jamais de la requête. */
export type PhotoOwner = 'product' | 'category';
const OWNER = {
  product: { table: 'products', uploadColumn: 'product_id', touch: ', updated_at = now()' },
  category: { table: 'categories', uploadColumn: 'category_id', touch: '' },
} as const;

/**
 * Associe un téléversement confirmé à un produit ou une catégorie, dans la transaction d'enregistrement de la fiche.
 * Vérifie que le fichier provient d'un téléversement de cet utilisateur, réussi, non expiré et pas encore utilisé.
 * L'ancienne photo n'est mise en file de suppression que dans cette même transaction : si l'enregistrement
 * échoue, rien n'est supprimé et l'ancienne photo reste en place.
 */
export async function attachPhoto(c: PoolClient, owner: PhotoOwner, ownerId: number, uploadId: string, userId: number) {
  const { rows: [u] } = await c.query(
    `SELECT file_key, url FROM photo_uploads
      WHERE id = $1 AND user_id = $2 AND status = 'uploaded' AND file_key IS NOT NULL
        AND created_at > now() - make_interval(hours => $3)
      FOR UPDATE`,
    [uploadId, userId, ABANDON_AFTER_HOURS],
  );
  if (!u) throw new ApiError('VALIDATION', 'Photo introuvable, expirée ou envoyée par un autre utilisateur : choisissez-la à nouveau.');
  const { table, uploadColumn, touch } = OWNER[owner];
  await queueCurrentPhoto(c, owner, ownerId, 'remplacee');
  await c.query(`UPDATE ${table} SET image_url = $2, image_key = $3${touch} WHERE id = $1`, [ownerId, u.url, u.file_key]);
  await c.query(`UPDATE photo_uploads SET status = 'attached', ${uploadColumn} = $2, attached_at = now() WHERE id = $1`, [uploadId, ownerId]);
}

export async function removePhoto(c: PoolClient, owner: PhotoOwner, ownerId: number) {
  const { table, touch } = OWNER[owner];
  await queueCurrentPhoto(c, owner, ownerId, 'retiree');
  await c.query(`UPDATE ${table} SET image_url = NULL, image_key = NULL${touch} WHERE id = $1`, [ownerId]);
}

/** Met la photo actuelle en file de suppression (à appeler aussi avant de supprimer la fiche). */
export async function queueCurrentPhoto(c: PoolClient, owner: PhotoOwner, ownerId: number, reason: string) {
  const { rows: [p] } = await c.query(`SELECT image_key FROM ${OWNER[owner].table} WHERE id = $1 FOR UPDATE`, [ownerId]);
  if (p?.image_key) {
    await c.query(`INSERT INTO photo_deletions (file_key, reason) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [p.image_key, reason]);
  }
}

export interface CleanupReport { abandoned: number; deleted: number; failed: number; orphans: number }

/**
 * Nettoyage : (1) téléversements jamais associés depuis 24 h → file de suppression ;
 * (2) fichiers distants de l'application Jar'Monie inconnus de la base (coupure entre l'envoi et l'enregistrement) ;
 * (3) suppression effective des fichiers en file, sauf s'ils sont encore utilisés par un produit ou une catégorie.
 */
export async function cleanupPhotos(pool: Pool, storage: PhotoStorage, opts: { orphans?: boolean } = {}): Promise<CleanupReport> {
  const report: CleanupReport = { abandoned: 0, deleted: 0, failed: 0, orphans: 0 };
  const { rows: stale } = await pool.query(
    `UPDATE photo_uploads SET status = 'discarded'
      WHERE status IN ('uploading', 'uploaded') AND created_at < now() - make_interval(hours => $1)
      RETURNING file_key`,
    [ABANDON_AFTER_HOURS],
  );
  for (const r of stale) {
    if (r.file_key) { await pool.query(`INSERT INTO photo_deletions (file_key, reason) VALUES ($1,'abandonnee') ON CONFLICT DO NOTHING`, [r.file_key]); report.abandoned++; }
  }

  if (opts.orphans && storage.list) {
    const remote = await storage.list();
    const cutoff = Date.now() - ABANDON_AFTER_HOURS * 3600_000;
    const ours = remote.filter((f) => f.customId?.startsWith(CUSTOM_ID_PREFIX) && f.uploadedAt < cutoff);
    if (ours.length) {
      const { rows: known } = await pool.query(
        `SELECT file_key FROM photo_uploads WHERE file_key = ANY($1) AND status IN ('uploaded', 'attached')
         UNION SELECT image_key FROM products WHERE image_key = ANY($1)
         UNION SELECT image_key FROM categories WHERE image_key = ANY($1)`,
        [ours.map((f) => f.key)],
      );
      const keep = new Set(known.map((k) => k.file_key));
      for (const f of ours.filter((x) => !keep.has(x.key))) {
        await pool.query(`INSERT INTO photo_deletions (file_key, reason) VALUES ($1,'orpheline') ON CONFLICT DO NOTHING`, [f.key]);
        report.orphans++;
      }
    }
  }

  // Ne jamais supprimer un fichier encore affiché par une fiche (sécurité si une clé a été réutilisée).
  await pool.query(`DELETE FROM photo_deletions d
     WHERE EXISTS (SELECT 1 FROM products p WHERE p.image_key = d.file_key)
        OR EXISTS (SELECT 1 FROM categories c WHERE c.image_key = d.file_key)`);
  const { rows: queue } = await pool.query(`SELECT file_key FROM photo_deletions WHERE attempts < 10 ORDER BY queued_at LIMIT 200`);
  if (!queue.length) return report;
  const keys = queue.map((q) => q.file_key as string);
  try {
    await storage.delete(keys);
    await pool.query(`DELETE FROM photo_deletions WHERE file_key = ANY($1)`, [keys]);
    report.deleted = keys.length;
  } catch (e) {
    await pool.query(`UPDATE photo_deletions SET attempts = attempts + 1, last_error = $2 WHERE file_key = ANY($1)`, [keys, String((e as Error).message).slice(0, 300)]);
    report.failed = keys.length;
  }
  return report;
}
