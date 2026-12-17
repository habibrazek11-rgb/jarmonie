import type { ApiErrorCode } from '@jarmonie/shared';

const STATUS: Record<ApiErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION: 400,
  NOT_FOUND: 404,
  INSUFFICIENT_STOCK: 409,
  TOTAL_MISMATCH: 409,
  DISCOUNT_NOT_ALLOWED: 403,
  INSUFFICIENT_CASH: 400,
  IDEMPOTENCY_CONFLICT: 409,
  PRODUCT_UNAVAILABLE: 409,
  CASH_CLOSED: 409,
  UPLOAD_FAILED: 502,
  PHOTOS_DISABLED: 503,
  CONFLICT: 409,
  INTERNAL: 500,
};

export class ApiError extends Error {
  readonly status: number;
  constructor(readonly code: ApiErrorCode, message: string, readonly details?: unknown) {
    super(message);
    this.status = STATUS[code];
  }
}
