/**
 * The typed HTTP client for the social API (`@dogpark/api`). Every JSON route goes through `call`, whose key, path
 * parameters, query and body are checked against `ApiRoutes`, so a client cannot send a request the
 * server does not define. Uploads and media downloads have their own methods because their bodies
 * are not JSON.
 */

import {
  API_ERROR_CODES,
  FEDERATION_ERRORS,
  fillPath,
  splitRouteKey,
  type ApiBody,
  type ApiErrorCode,
  type ApiErrorDetails,
  type ApiPathParams,
  type ApiQuery,
  type ApiRes,
  type ApiRouteKey,
  type MediaInfo,
  type MediaKind,
  type MediaScopeKind,
} from '@dogpark/shared';
import type { CancelToken, HttpResponse, MultipartBody, PickedFile, Platform } from './platform.ts';

/**
 * Codes a call can fail with: the server's, plus two that never reach the server, plus the one a
 * group's home elsewhere adds: its terms must be accepted first.
 */
export type ClientErrorCode = ApiErrorCode | 'NetworkError' | 'Cancelled' | typeof FEDERATION_ERRORS.terms;

export class ApiClientError extends Error {
  override readonly name = 'ApiClientError';
  constructor(
    readonly code: ClientErrorCode,
    /** Written for the person using the app. */
    message: string,
    /** HTTP status; 0 when no response arrived. */
    readonly status: number,
    /** Machine-readable detail for a few codes: `LimitReached` names the limit. */
    readonly details?: ApiErrorDetails,
  ) {
    super(message);
  }
}

export function isApiError(error: unknown, code?: ClientErrorCode): error is ApiClientError {
  return error instanceof ApiClientError && (code === undefined || error.code === code);
}

/** Routes whose bodies are not JSON; use `uploadMedia` and `uploadEncrypted` for them. */
type UploadRouteKey = 'POST /api/media' | 'POST /api/media/encrypted';
export type JsonRouteKey = Exclude<ApiRouteKey, UploadRouteKey>;

type ParamsPart<K extends string> = [ApiPathParams<K>] extends [never]
  ? { params?: never }
  : { params: Record<ApiPathParams<K>, string> };
type BodyPart<K extends ApiRouteKey> = [ApiBody<K>] extends [never] ? { body?: never } : { body: ApiBody<K> };
type QueryPart<K extends ApiRouteKey> = [ApiQuery<K>] extends [never]
  ? { query?: never }
  : {} extends ApiQuery<K>
    ? { query?: ApiQuery<K> }
    : { query: ApiQuery<K> };

export type CallOptions<K extends JsonRouteKey> = ParamsPart<K> & BodyPart<K> & QueryPart<K> & { cancel?: CancelToken };
/** The options argument is optional exactly when nothing in it is required. */
export type CallArgs<K extends JsonRouteKey> = {} extends CallOptions<K> ? [options?: CallOptions<K>] : [options: CallOptions<K>];

export interface UploadProgress {
  sent: number;
  total: number;
}

export interface ApiClientOptions {
  platform: Platform;
  /** Origin of the API, such as `https://dogpark.space`. No trailing slash needed. */
  baseUrl: string;
  /** Called when the server answers 401: the site's session is gone. */
  onUnauthorized: () => void;
  /**
   * Called when the server answers 403 `SocialConsentNeeded` or `SocialUnsupported`: the person is
   * signed in to the site, but their account has not given (or cannot give) what groups need.
   */
  onBlocked?: (reason: BlockedReason, message: string) => void;
  /** Rewrites every JSON answer before it is returned: a client of another deployment rebases its paths. */
  transform?: (value: unknown) => unknown;
}

/** Why a signed-in member cannot use the social space: see `SessionState`'s `blocked`. */
export type BlockedReason = 'consent' | 'unsupported';

const BLOCKED: Partial<Record<string, BlockedReason>> = { SocialConsentNeeded: 'consent', SocialUnsupported: 'unsupported' };

const STATUS_CODES: Record<number, ApiErrorCode> = {
  400: 'InvalidRequest',
  401: 'AuthRequired',
  403: 'Forbidden',
  404: 'NotFound',
  409: 'Conflict',
  413: 'PayloadTooLarge',
  415: 'UnsupportedMedia',
  429: 'RateLimited',
};

const FALLBACK_MESSAGES: Record<ClientErrorCode, string> = {
  InvalidRequest: 'Something in that request was not right.',
  AuthRequired: 'Please sign in again.',
  Forbidden: 'You do not have permission to do that.',
  NotFound: 'That could not be found. It may have been deleted.',
  Conflict: 'That changed while you were working on it. Please try again.',
  NotOnboarded: 'Finish setting up your account first.',
  OutsideArea: 'Only people in this group’s area can post here. You can still read along.',
  PayloadTooLarge: 'That is too large.',
  UnsupportedMedia: 'That kind of file is not supported.',
  RateLimited: 'You are doing that too often. Wait a moment and try again.',
  UpstreamFailure: 'A server this app depends on did not answer. Please try again.',
  SocialConsentNeeded: 'Sign in once more to let this app post in groups for you.',
  SocialUnsupported: 'Your account’s server does not allow what groups need, so groups and chat are not available with this account.',
  SpacesUnsupported: 'Your account’s server does not support group spaces yet.',
  InternalError: 'Something went wrong on our side. Please try again.',
  LimitReached: 'This community cannot take that right now. Ask the people who run it.',
  NetworkError: 'Could not reach the server. Check your connection.',
  TermsRequired: 'Agree to the terms of the community this group is on first.',
  Cancelled: 'Cancelled.',
};

/** Only reads are retried, and only on failures that say nothing about whether the server acted. */
const RETRY_DELAYS_MS = [300, 1200];
/**
 * Uploads sent at once; the rest wait their turn. A post can carry ten files and the API lets one
 * person have four uploads under way (`UPLOADS_PER_PERSON` in `@dogpark/api`), which leaves room for a
 * second device.
 */
export const UPLOADS_AT_ONCE = 3;

export class ApiClient {
  readonly baseUrl: string;
  private uploading = 0;
  private readonly uploadsWaiting: (() => void)[] = [];

  constructor(private readonly options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  /** Builds the absolute URL of a path on the API. */
  url(path: string, query?: Record<string, unknown>): string {
    let url = `${this.baseUrl}${path}`;
    const qs = encodeQuery(query);
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
    return url;
  }

  async call<K extends JsonRouteKey>(key: K, ...args: CallArgs<K>): Promise<ApiRes<K>> {
    const options = (args[0] ?? {}) as { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; cancel?: CancelToken };
    const { method, path } = splitRouteKey(key);
    const url = this.url(fillPath(path, options.params), options.query);
    const headers: Record<string, string> = { accept: 'application/json' };
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const attempts = method === 'GET' ? RETRY_DELAYS_MS.length + 1 : 1;
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.send(method, url, headers, body, options.cancel);
        return (await this.readJson(response)) as ApiRes<K>;
      } catch (error) {
        const retryable = isApiError(error) && (error.code === 'NetworkError' || error.status === 502 || error.status === 503 || error.status === 504);
        if (!retryable || attempt + 1 >= attempts || options.cancel?.cancelled) throw error;
        await delay(RETRY_DELAYS_MS[attempt]!);
      }
    }
  }

  /**
   * POSTs to one of the site's own form endpoints (`/logout`, `/logout/everywhere`), asking for JSON
   * instead of the redirect a form gets. Not retried: the caller must know whether it happened.
   */
  async postSite(path: string, cancel?: CancelToken): Promise<void> {
    const response = await this.send('POST', this.url(path), { accept: 'application/json' }, undefined, cancel);
    await this.readJson(response);
  }

  /** `POST /api/media`: a multipart upload. Resolves once the server has processed the file. */
  async uploadMedia(
    input: { file: PickedFile; scopeKind: MediaScopeKind; scopeId: string; alt?: string },
    onProgress?: (progress: UploadProgress) => void,
    cancel?: CancelToken,
  ): Promise<MediaInfo> {
    // The API places the file by these before it takes the file, so they go first in the form.
    const fields: Record<string, string> = { scopeKind: input.scopeKind, scopeId: input.scopeId };
    if (input.alt) fields.alt = input.alt;
    const response = await this.uploadInTurn(() =>
      this.send(
        'POST',
        this.url('/api/media'),
        { accept: 'application/json' },
        { kind: 'multipart', fields, file: { field: 'file', file: input.file } },
        cancel,
        onProgress ? (sent, total) => onProgress({ sent, total }) : undefined,
      ),
    );
    return (await this.readJson(response)) as MediaInfo;
  }

  /** `POST /api/media/encrypted`: raw ciphertext for an encrypted chat. */
  async uploadEncrypted(
    ciphertext: Uint8Array,
    query: { chatId: string; kind: MediaKind },
    onProgress?: (progress: UploadProgress) => void,
    cancel?: CancelToken,
  ): Promise<{ id: string }> {
    const response = await this.uploadInTurn(() =>
      this.send(
        'POST',
        this.url('/api/media/encrypted', query),
        { accept: 'application/json', 'content-type': 'application/octet-stream' },
        ciphertext,
        cancel,
        onProgress ? (sent, total) => onProgress({ sent, total }) : undefined,
      ),
    );
    return (await this.readJson(response)) as { id: string };
  }

  /** Sends an upload when one of the `UPLOADS_AT_ONCE` places is free. One cancelled while it waits is never sent. */
  private async uploadInTurn<T>(send: () => Promise<T>): Promise<T> {
    if (this.uploading >= UPLOADS_AT_ONCE) await new Promise<void>((resolve) => this.uploadsWaiting.push(resolve));
    else this.uploading++;
    try {
      return await send();
    } finally {
      // The place goes straight to whoever waited longest, so an upload starting now cannot take it too.
      const next = this.uploadsWaiting.shift();
      if (next) next();
      else this.uploading--;
    }
  }

  /** Downloads bytes from a raw path such as `/media/<id>`. Retried like a read. */
  async fetchBytes(path: string, cancel?: CancelToken): Promise<Uint8Array> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.send('GET', this.url(path), {}, undefined, cancel);
        if (response.status >= 400) await this.readJson(response);
        return await response.bytes();
      } catch (error) {
        const retryable = isApiError(error, 'NetworkError') || (isApiError(error) && error.status >= 502 && error.status <= 504);
        if (!retryable || attempt >= RETRY_DELAYS_MS.length || cancel?.cancelled) throw error;
        await delay(RETRY_DELAYS_MS[attempt]!);
      }
    }
  }

  private async send(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string | Uint8Array | MultipartBody | undefined,
    cancel?: CancelToken,
    onUploadProgress?: (sent: number, total: number) => void,
  ): Promise<HttpResponse> {
    if (cancel?.cancelled) throw new ApiClientError('Cancelled', FALLBACK_MESSAGES.Cancelled, 0);
    let response: HttpResponse;
    try {
      // The site's session cookie goes with every request; the platform sends it as a browser does.
      response = await this.options.platform.http({
        method,
        url,
        headers: { ...headers },
        ...(body !== undefined ? { body } : {}),
        ...(cancel ? { cancel } : {}),
        ...(onUploadProgress ? { onUploadProgress } : {}),
      });
    } catch {
      if (cancel?.cancelled) throw new ApiClientError('Cancelled', FALLBACK_MESSAGES.Cancelled, 0);
      throw new ApiClientError('NetworkError', FALLBACK_MESSAGES.NetworkError, 0);
    }
    if (response.status === 401) this.options.onUnauthorized();
    return response;
  }

  private async readJson(response: HttpResponse): Promise<unknown> {
    let text = '';
    try {
      text = await response.text();
    } catch {
      throw new ApiClientError('NetworkError', FALLBACK_MESSAGES.NetworkError, response.status);
    }
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (response.status >= 400) {
      const error = errorFromResponse(response.status, parsed);
      const blocked = response.status === 403 ? BLOCKED[error.code] : undefined;
      if (blocked) this.options.onBlocked?.(blocked, error.message);
      throw error;
    }
    if (parsed === undefined) {
      throw new ApiClientError('InternalError', 'The server sent an answer the app could not read.', response.status);
    }
    return this.options.transform ? this.options.transform(parsed) : parsed;
  }
}

function errorFromResponse(status: number, body: unknown): ApiClientError {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const rawCode = record.error;
  const code: ClientErrorCode =
    rawCode === FEDERATION_ERRORS.terms
      ? FEDERATION_ERRORS.terms
      : typeof rawCode === 'string' && (API_ERROR_CODES as readonly string[]).includes(rawCode)
      ? (rawCode as ApiErrorCode)
      : (STATUS_CODES[status] ?? (status >= 500 ? (status === 502 || status === 503 || status === 504 ? 'UpstreamFailure' : 'InternalError') : 'InvalidRequest'));
  const message = typeof record.message === 'string' && record.message.trim() ? record.message.slice(0, 500) : FALLBACK_MESSAGES[code];
  const details = record.details && typeof record.details === 'object' ? (record.details as ApiErrorDetails) : undefined;
  return new ApiClientError(code, message, status, details);
}

/** Encodes a query object. `undefined` and `null` values are left out; arrays repeat the key. */
export function encodeQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return parts.join('&');
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A `CancelToken` with a `cancel()` the caller keeps. */
export function cancelSource(): { token: CancelToken; cancel: () => void } {
  let cancelled = false;
  const listeners: (() => void)[] = [];
  return {
    token: {
      get cancelled() {
        return cancelled;
      },
      onCancel(listener) {
        if (cancelled) listener();
        else listeners.push(listener);
      },
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const listener of listeners.splice(0)) listener();
    },
  };
}

export { FALLBACK_MESSAGES as API_ERROR_MESSAGES };
