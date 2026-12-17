import { randomUUID } from 'node:crypto';
import type { Pool } from '../db.js';
import { CUSTOM_ID_PREFIX, sniffImage, type PhotoStorage } from '../photos.js';
import { restoreBackup, type Backup } from './backup.js';
import { LOCAL_PHOTO_BASE } from './photos.js';

/**
 * Remplace les données du serveur en ligne par celles d'un poste autonome (fichier .jmsauv).
 * Les photos, rangées sur le disque du poste, sont envoyées au stockage en ligne et les fiches pointent vers elles.
 */
export async function importBackup(pool: Pool, b: Backup, storage: PhotoStorage | null): Promise<{ photos: number; photosSkipped: number }> {
  const used = new Set<string>();
  for (const t of ['products', 'categories']) for (const r of b.tables[t]!) {
    if (String(r.image_url ?? '').startsWith(LOCAL_PHOTO_BASE)) used.add(r.image_key as string);
  }
  const online = new Map<string, { key: string; url: string }>();
  // Tout est envoyé avant de toucher à la base : un envoi en échec ne laisse rien à moitié fait.
  if (storage) for (const name of used) {
    const bytes = b.photos.get(name);
    const mime = bytes && sniffImage(bytes);
    if (bytes && mime) online.set(name, await storage.upload(bytes, name, mime, CUSTOM_ID_PREFIX + randomUUID()));
  }
  const tables = { ...b.tables };
  for (const t of ['products', 'categories']) {
    tables[t] = b.tables[t]!.map((r) => {
      if (!String(r.image_url ?? '').startsWith(LOCAL_PHOTO_BASE)) return r;
      const p = online.get(r.image_key as string);
      return { ...r, image_url: p?.url ?? null, image_key: p?.key ?? null };
    });
  }
  // Historique d'envoi propre au poste : ses fichiers n'existent pas en ligne.
  tables.photo_uploads = b.tables.photo_uploads!.filter((r) => !String(r.url ?? '').startsWith(LOCAL_PHOTO_BASE) && r.url);
  tables.photo_deletions = [];
  // La version publiée de l'application appartient au serveur, pas aux données du poste.
  const { rows: release } = await pool.query(`SELECT * FROM settings WHERE key = 'app_release'`);
  tables.settings = [...b.tables.settings!.filter((r) => r.key !== 'app_release'), ...release];
  await restoreBackup(pool, '', { ...b, tables, photos: new Map() });
  return { photos: online.size, photosSkipped: used.size - online.size };
}
