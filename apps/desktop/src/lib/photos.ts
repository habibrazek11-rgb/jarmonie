import { unwrap, ApiFailure } from './api';

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export interface UploadedPhoto { uploadId: string; url: string; size: number; mime: string }

/** Contrôle local avant envoi (le serveur refait tous les contrôles sur le contenu réel). */
export function checkPhoto(file: File): string | null {
  if (!PHOTO_TYPES.includes(file.type)) return 'Format non pris en charge : choisissez une image JPEG, PNG ou WebP.';
  if (file.size > PHOTO_MAX_BYTES) return `Photo trop lourde (${(file.size / 1024 / 1024).toFixed(1).replace('.', ',')} Mo) : 5 Mo maximum.`;
  if (!file.size) return 'Fichier vide.';
  return null;
}

/** Envoie la photo via le processus principal (aucun jeton ni adresse de stockage côté interface). */
export async function uploadPhoto(file: File, onProgress: (ratio: number) => void): Promise<UploadedPhoto> {
  const bad = checkPhoto(file);
  if (bad) throw new ApiFailure('http', 'VALIDATION', bad);
  const requestId = crypto.randomUUID();
  const off = window.jarmonie.photos.onProgress((p) => { if (p.requestId === requestId) onProgress(p.total ? p.sent / p.total : 1); });
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return unwrap(await window.jarmonie.photos.upload<UploadedPhoto>(requestId, bytes, file.type));
  } finally {
    off();
  }
}

/** Aperçu local en data: (seul schéma local autorisé par la politique de sécurité du contenu). */
export function previewOf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Lecture du fichier impossible.'));
    r.readAsDataURL(file);
  });
}
