/** Turns thrown errors into `{ error, message }` responses, and logs the ones that are our fault. */

import type { ApiErrorBody } from '@dogpark/shared';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Logger } from '../context.ts';
import { ApiError } from '../errors.ts';

export function errorBody(error: ApiError): ApiErrorBody {
  return error.details ? { error: error.code, message: error.message, details: error.details } : { error: error.code, message: error.message };
}

export function errorResponse(c: Context, error: ApiError): Response {
  return c.json(errorBody(error), error.status as ContentfulStatusCode);
}

/** A path as the logs write it. A shared event's link is its permission, so its token is left out. */
export function loggedPath(path: string): string {
  return path.replace(/^(\/e\/|\/api\/events\/shared\/)[^/]+/, '$1[redacted]');
}

export function createErrorHandler(log: Logger) {
  return (err: Error, c: Context): Response => {
    if (err instanceof ApiError) {
      if (err.status >= 500) log.error('request failed upstream', { method: c.req.method, path: loggedPath(c.req.path), code: err.code, error: err });
      return errorResponse(c, err);
    }
    if (err instanceof HTTPException && err.status === 413) {
      return errorResponse(c, new ApiError('PayloadTooLarge', 'That request is too large.'));
    }
    log.error('unhandled error', { method: c.req.method, path: loggedPath(c.req.path), error: err });
    return errorResponse(c, new ApiError('InternalError', 'Something went wrong on our side. Please try again.'));
  };
}
