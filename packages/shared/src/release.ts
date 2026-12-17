/** Version de l'application Windows publiée pour tous les postes (bouton « Mise à jour »). */
export interface AppRelease {
  version: string;
  url: string;
  size: number;
  sha256: string;
  /** Nouveautés, une par ligne. */
  notes: string;
  publishedAt: string;
  /** Signature Ed25519 de releasePayload : seul un fichier publié par le propriétaire est accepté. */
  signature: string;
}

/** Contenu signé : toute modification (adresse, fichier, version) rend la signature invalide. */
export const releasePayload = (r: Pick<AppRelease, 'version' | 'url' | 'size' | 'sha256' | 'notes'>) =>
  JSON.stringify([r.version, r.url, r.size, r.sha256, r.notes]);

/** « 2.10.0 » est plus récent que « 2.9.3 ». */
export function isNewerVersion(a: string, b: string): boolean {
  const n = (v: string) => v.split('.').map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
