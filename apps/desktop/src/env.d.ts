/// <reference types="vite/client" />
import type { CashReport, Sale, ShopSettings } from '@jarmonie/shared';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** Session de connexion ouverte côté serveur. */
export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
}

export type BridgeResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; kind: 'network' | 'http' | 'config'; status?: number; error: { code: string; message: string; details?: unknown } };

export interface LocalConfig {
  apiUrl: string;
  printerName: string;
  silentPrint: boolean;
  printLogo: boolean;
  appVersion: string;
  /** Version autonome : base de données sur ce poste, sans Internet. */
  local: boolean;
  /** Aucun compte encore créé (premier démarrage de la version autonome). */
  needsOwner: boolean;
}

export type LocalResult = { ok: true; message?: string } | { ok: false; error: string; canceled?: boolean };

declare global {
  interface Window {
    jarmonie: {
      config: { get(): Promise<LocalConfig>; set(patch: Partial<LocalConfig>): Promise<LocalConfig> };
      api: { request<T = unknown>(method: HttpMethod, path: string, body?: unknown): Promise<BridgeResult<T>> };
      photos: {
        upload<T = unknown>(requestId: string, bytes: Uint8Array, type: string): Promise<BridgeResult<T>>;
        onProgress(cb: (p: { requestId: string; sent: number; total: number }) => void): () => void;
      };
      auth: {
        login(username: string, password: string): Promise<BridgeResult<{ user: import('@jarmonie/shared').User; session: SessionInfo; start: import('@jarmonie/shared').LoginStart | null }>>;
        logout(): Promise<void>;
      };
      local: {
        createOwner(input: { displayName: string; username: string; password: string }): Promise<LocalResult>;
        backup(): Promise<LocalResult>;
        restore(): Promise<LocalResult>;
        canStartOver(): Promise<boolean>;
        startOver(): Promise<LocalResult>;
        lastAutoBackup(): Promise<string | null>;
      };
      /** Enregistre les données d'un écran (PDF ou CSV) à l'endroit choisi. */
      report: {
        save(doc: import('./lib/report').ReportDoc, format: import('./lib/report').ReportFormat, shop: ShopSettings, madeBy: string): Promise<LocalResult>;
      };
      /** Ouvre un message prérempli dans WhatsApp, le SMS ou l'email de Windows, ou copie un texte. Rien n'est envoyé sans l'utilisateur. */
      messages: { open(link: string): Promise<LocalResult>; copy(text: string): Promise<void> };
      printer: {
        list(): Promise<{ name: string; displayName: string; isDefault: boolean }[]>;
        printTicket(sale: Sale, shop: ShopSettings, reprint: boolean): Promise<{ ok: boolean; error?: string }>;
        printCashReport(report: CashReport, shop: ShopSettings): Promise<{ ok: boolean; error?: string }>;
      };
    };
  }
}
