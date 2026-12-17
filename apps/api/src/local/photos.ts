import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { CUSTOM_ID_PREFIX, type PhotoStorage } from '../photos.js';

/** Schéma d'URL des photos enregistrées sur le poste, servi par le processus principal d'Electron. */
export const LOCAL_PHOTO_BASE = 'jm-photo://local/';
/** Seuls noms de fichier acceptés : aucun chemin ne peut sortir du dossier des photos. */
export const LOCAL_PHOTO_NAME = /^photo-[0-9a-z-]{1,60}\.(jpg|png|webp)$/;

export function writePhoto(dir: string, name: string, bytes: Uint8Array) {
  if (!LOCAL_PHOTO_NAME.test(name)) throw new Error('Nom de photo refusé');
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, name), 'w');
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Photos dans un dossier du poste : aucune connexion Internet nécessaire. */
export function localPhotoStorage(dir: string): PhotoStorage {
  mkdirSync(dir, { recursive: true });
  return {
    name: 'local',
    async upload(bytes, fileName) {
      writePhoto(dir, fileName, bytes);
      return { key: fileName, url: LOCAL_PHOTO_BASE + fileName };
    },
    async delete(keys) {
      for (const k of keys) if (LOCAL_PHOTO_NAME.test(k)) rmSync(join(dir, k), { force: true });
    },
    async list() {
      return readdirSync(dir).filter((f) => LOCAL_PHOTO_NAME.test(f)).map((f) => ({
        key: f, customId: CUSTOM_ID_PREFIX + f.replace(/^photo-|\.\w+$/g, ''), uploadedAt: statSync(join(dir, f)).mtimeMs,
      }));
    },
  };
}
