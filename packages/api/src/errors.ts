/** The one error type routes throw. The HTTP layer turns it into `{ error, message }` with its status. */

import type { ApiErrorCode, ApiErrorDetails } from '@dogpark/shared';

const STATUS: Record<ApiErrorCode, number> = {
  InvalidRequest: 400,
  AuthRequired: 401,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  NotOnboarded: 403,
  SocialConsentNeeded: 403,
  SocialUnsupported: 403,
  SpacesUnsupported: 403,
  OutsideArea: 403,
  PayloadTooLarge: 413,
  UnsupportedMedia: 415,
  RateLimited: 429,
  UpstreamFailure: 502,
  InternalError: 500,
  LimitReached: 403,
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details: ApiErrorDetails | undefined;

  /** `message` is shown to the person using the app: say what happened and what they can do. */
  constructor(code: ApiErrorCode, message: string, options?: { cause?: unknown; details?: ApiErrorDetails }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiError';
    this.code = code;
    this.status = STATUS[code];
    this.details = options?.details;
  }
}

export const invalid = (message: string) => new ApiError('InvalidRequest', message);
export const forbidden = (message = 'You do not have permission to do that.') => new ApiError('Forbidden', message);
export const notFound = (what = 'That') => new ApiError('NotFound', `${what} could not be found.`);
export const conflict = (message: string) => new ApiError('Conflict', message);
export const upstream = (message: string, cause?: unknown) => new ApiError('UpstreamFailure', message, { cause });
