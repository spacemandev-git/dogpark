/** The one error type routes throw. The HTTP layer turns it into `{ error, message }` with its status. */

import type { ApiErrorCode } from '@dogpark/shared';

const STATUS: Record<ApiErrorCode, number> = {
  InvalidRequest: 400,
  AuthRequired: 401,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  NotOnboarded: 403,
  OutsideArea: 403,
  PayloadTooLarge: 413,
  UnsupportedMedia: 415,
  RateLimited: 429,
  UpstreamFailure: 502,
  Unavailable: 503,
  InternalError: 500,
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  /** `message` is shown to the person using the app: say what happened and what they can do. */
  constructor(code: ApiErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ApiError';
    this.code = code;
    this.status = STATUS[code];
  }
}

export const invalid = (message: string) => new ApiError('InvalidRequest', message);
export const forbidden = (message = 'You do not have permission to do that.') => new ApiError('Forbidden', message);
export const notFound = (what = 'That') => new ApiError('NotFound', `${what} could not be found.`);
export const conflict = (message: string) => new ApiError('Conflict', message);
export const unavailable = (message: string) => new ApiError('Unavailable', message);
export const upstream = (message: string, cause?: unknown) => new ApiError('UpstreamFailure', message, { cause });
