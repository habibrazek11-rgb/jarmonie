import type { CheckoutRequest, CheckoutResponse, Sale } from '@jarmonie/shared';
import { ApiFailure, call } from './api';

/**
 * Encaissement en attente de confirmation, conservé localement (survit à un redémarrage).
 * Tant qu'il existe, aucune nouvelle vente ne démarre : on retrouve d'abord son résultat.
 */
export interface PendingCheckout {
  request: CheckoutRequest;
  startedAt: string;
  summary: string;
  /** Client du Club, pour le retrouver si la vente doit être reprise. */
  customerPhone?: string;
}

const KEY = 'jm.pendingCheckout';

export const pending = {
  load(): PendingCheckout | null {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? (JSON.parse(raw) as PendingCheckout) : null;
    } catch {
      return null;
    }
  },
  save(p: PendingCheckout) {
    localStorage.setItem(KEY, JSON.stringify(p));
  },
  clear() {
    localStorage.removeItem(KEY);
  },
};

export type SubmitResult =
  | { status: 'ok'; sale: Sale; replayed: boolean }
  | { status: 'uncertain'; message: string }
  | { status: 'rejected'; error: ApiFailure };

export async function submitCheckout(p: PendingCheckout): Promise<SubmitResult> {
  pending.save(p);
  try {
    const r = await call<CheckoutResponse>('POST', '/sales', p.request);
    pending.clear();
    return { status: 'ok', sale: r.sale, replayed: r.replayed };
  } catch (e) {
    if (e instanceof ApiFailure && !e.isNetwork && e.code !== 'UNAUTHENTICATED') {
      pending.clear(); // refus métier certain : la vente n'a pas été enregistrée
      return { status: 'rejected', error: e };
    }
    return { status: 'uncertain', message: e instanceof Error ? e.message : 'Connexion perdue.' };
  }
}

export type VerifyResult = { status: 'found'; sale: Sale } | { status: 'absent' } | { status: 'unknown'; message: string };

export async function verifyCheckout(key: string): Promise<VerifyResult> {
  try {
    const r = await call<{ sale: Sale }>('GET', `/sales/by-key/${key}`);
    pending.clear();
    return { status: 'found', sale: r.sale };
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'NOT_FOUND') return { status: 'absent' };
    return { status: 'unknown', message: e instanceof Error ? e.message : 'Connexion perdue.' };
  }
}
