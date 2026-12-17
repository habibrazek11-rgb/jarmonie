import { app } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface LocalConfig {
  apiUrl: string;
  printerName: string;
  silentPrint: boolean;
  printLogo: boolean;
}

declare const __DEFAULT_API_URL__: string;

const DEFAULTS: LocalConfig = {
  apiUrl: typeof __DEFAULT_API_URL__ === 'string' ? __DEFAULT_API_URL__ : '',
  printerName: '',
  silentPrint: false,
  printLogo: true,
};

const file = () => join(app.getPath('userData'), 'config.json');

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/;

export function loadConfig(): LocalConfig {
  try {
    const c: LocalConfig = { ...DEFAULTS, ...JSON.parse(readFileSync(file(), 'utf8')) };
    // Poste passé de la version autonome à la version en ligne : l'ancienne adresse interne n'existe plus.
    if (!c.apiUrl || (app.isPackaged && LOOPBACK.test(c.apiUrl))) c.apiUrl = DEFAULTS.apiUrl;
    return c;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveConfig(c: LocalConfig): void {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(c, null, 2), 'utf8');
}

/** HTTPS obligatoire, sauf serveur local (développement). */
export function validateApiUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Adresse invalide. Exemple : https://api.jarmonie.tn');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
    throw new Error('L’adresse du serveur doit commencer par https:// (http:// est réservé au serveur local).');
  }
  if (u.username || u.password) throw new Error('L’adresse ne doit pas contenir d’identifiants.');
  return u.origin + u.pathname.replace(/\/+$/, '');
}
