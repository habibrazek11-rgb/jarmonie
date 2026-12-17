import type { BridgeResult, HttpMethod } from '../env';

export class ApiFailure extends Error {
  constructor(
    readonly kind: 'network' | 'http' | 'config',
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
  get isNetwork() {
    return this.kind === 'network' || (this.status ?? 0) >= 500;
  }
}

let onUnauthenticated: (() => void) | null = null;
export function setUnauthenticatedHandler(fn: () => void) {
  onUnauthenticated = fn;
}

export function unwrap<T>(r: BridgeResult<T>): T {
  if (r.ok) return r.data;
  if (r.error.code === 'UNAUTHENTICATED' && onUnauthenticated) onUnauthenticated();
  throw new ApiFailure(r.kind, r.error.code, r.error.message, r.status, r.error.details);
}

export async function call<T>(method: HttpMethod, path: string, body?: unknown): Promise<T> {
  return unwrap(await window.jarmonie.api.request<T>(method, path, body));
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Erreur inattendue.');
