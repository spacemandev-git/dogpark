/**
 * Plain XRPC over fetch for the live gateway, and the one place remote refusals become `ApiError`s
 * with messages a person can act on. Everything here treats the remote answer as untrusted.
 */

import { ApiError } from '../../errors.ts';
import { readResponseCapped } from '../../http/streams.ts';
import { CONSENT_MESSAGE } from '../../auth/middleware.ts';
import type { FetchHandler } from '../people.ts';

/** A refusal from a PDS or the group host: its HTTP status and atproto error name. */
export class XrpcError extends Error {
  constructor(
    readonly nsid: string,
    readonly status: number,
    readonly error: string,
    message: string,
  ) {
    super(`${nsid} failed (${status} ${error}): ${message}`);
    this.name = 'XrpcError';
  }
}

/** Something that sends an XRPC request relative to a service: a person's session, a password session, or a bare origin. */
export type { FetchHandler };

export function originHandler(origin: string, fetchImpl: typeof fetch = fetch): FetchHandler {
  return (path, init) => fetchImpl(new URL(path, origin), init);
}

export const XRPC_MAX_BYTES = 8 * 1024 * 1024;
/**
 * How long one call may take, answer included. The servers called are other people's as often as
 * ours, and one that accepts a request and says nothing would otherwise hold a reconciler pass
 * (and one of the sweep's few workers) for the five minutes Bun allows a request by default.
 */
export const XRPC_TIMEOUT_MS = 30_000;

async function readJson(nsid: string, res: Response): Promise<unknown> {
  const text = await readResponseCapped(res, XRPC_MAX_BYTES);
  if (text === null) throw new XrpcError(nsid, 502, 'ResponseTooLarge', 'The answer was too large.');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: 'InvalidResponse', message: text.slice(0, 200) };
  }
}

export async function checked(nsid: string, res: Response): Promise<Record<string, unknown>> {
  const body = await readJson(nsid, res);
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  if (!res.ok) {
    const error = typeof obj.error === 'string' ? obj.error : `Http${res.status}`;
    const message = typeof obj.message === 'string' ? obj.message : res.statusText;
    throw new XrpcError(nsid, res.status, error, message);
  }
  return obj;
}

export async function xrpcQuery(
  handler: FetchHandler,
  nsid: string,
  params: Record<string, string | number | undefined> = {},
  headers: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) query.set(k, String(v));
  const qs = query.toString();
  const res = await handler(`/xrpc/${nsid}${qs ? `?${qs}` : ''}`, { method: 'GET', headers, signal: AbortSignal.timeout(XRPC_TIMEOUT_MS) });
  return checked(nsid, res);
}

export async function xrpcProcedure(
  handler: FetchHandler,
  nsid: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const res = await handler(`/xrpc/${nsid}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(XRPC_TIMEOUT_MS),
  });
  return checked(nsid, res);
}

/**
 * A refusal as an `XrpcError`, whether it came from these helpers or from `@atproto/lex-*` (whose
 * errors carry the same `error` name and HTTP `status`). Null for anything else.
 */
export function asXrpcError(e: unknown): XrpcError | null {
  if (e instanceof XrpcError) return e;
  if (e && typeof e === 'object' && typeof (e as { error?: unknown }).error === 'string') {
    const { error, status, message } = e as { error: string; status?: unknown; message?: unknown };
    return new XrpcError('lex', typeof status === 'number' ? status : 400, error, typeof message === 'string' ? message : error);
  }
  return null;
}

/** Whether `e` is a refusal named `name` (any of them). */
export function isXrpcError(e: unknown, ...names: string[]): boolean {
  const x = asXrpcError(e);
  return !!x && (names.length === 0 || names.includes(x.error));
}

/**
 * A server that does not have the method at all: atproto's `MethodNotImplemented` (501), or the
 * `XRPCNotSupported` some PDS versions answer for a method they do not route.
 */
export function isUnimplemented(e: XrpcError): boolean {
  return e.error === 'MethodNotImplemented' || e.error === 'XRPCNotSupported' || e.status === 501;
}

/** What the person was trying to do, for the messages below: "post in this group". */
export type Doing = string;

/**
 * Turns a failure of a remote call into an `ApiError`. `ApiError`s pass through. Refusals are
 * mapped by their atproto name; anything else (network failure, a malformed answer) is an
 * `UpstreamFailure` that says the server could not be reached.
 */
export function toApiError(error: unknown, doing: Doing): ApiError {
  if (error instanceof ApiError) return error;
  const e = asXrpcError(error);
  if (e) {
    if (isUnimplemented(e)) {
      // A PDS from before atproto spaces: nothing will change by trying again.
      return e.nsid.startsWith('com.atproto.space.')
        ? new ApiError('SpacesUnsupported', `Your account’s server does not support group spaces yet, so you cannot ${doing} with this account.`, { cause: e })
        : new ApiError('SpacesUnsupported', `Your account’s server does not support what groups need yet, so you cannot ${doing} with this account.`, { cause: e });
    }
    switch (e.error) {
      case 'Forbidden':
      case 'NotAuthorized':
      case 'ScopeMissing':
      case 'ScopeMissingError':
      case 'NotAssignable':
      case 'ScopeNotHeld':
        return new ApiError('Forbidden', `You do not have permission to ${doing}.`, { cause: e });
      case 'NotAllowed':
        return new ApiError(
          'Forbidden',
          'The group host is not letting new groups be started by this account yet. Ask the community’s admins to let you start groups.',
          { cause: e },
        );
      case 'LastConfigurer':
        return new ApiError(
          'Conflict',
          'Someone else must be able to run the group first. Give another member the admin role, then try again.',
          { cause: e },
        );
      case 'RoleInUse':
        return new ApiError('Conflict', 'Members still hold that role. Take it away from them first.', { cause: e });
      case 'MemberRole':
        return new ApiError('InvalidRequest', 'Every member must keep the member role.', { cause: e });
      case 'HandleTaken':
      case 'HandleNotAvailable':
      case 'SpaceAlreadyExists':
      case 'RecordAlreadyExists':
        return new ApiError('Conflict', `That already exists, so we could not ${doing}.`, { cause: e });
      case 'JoinClosed':
        return new ApiError('Forbidden', 'This group only lets people in by invitation.', { cause: e });
      case 'NotAMember':
        return new ApiError('NotFound', 'You are not a member of this group.', { cause: e });
      case 'GroupNotFound':
        return new ApiError('NotFound', 'That group could not be found. It may have been deleted.', { cause: e });
      case 'JoinRequestNotFound':
        return new ApiError('NotFound', 'That request to join is no longer waiting.', { cause: e });
      case 'InviteNotFound':
      case 'InvalidInvite':
        return new ApiError('NotFound', 'That invitation is no longer waiting.', { cause: e });
      case 'SpaceNotFound':
      case 'SpaceDeleted':
      case 'RecordNotFound':
      case 'RepoNotFound':
      case 'SubjectNotFound':
      case 'NotFound':
        return new ApiError('NotFound', `That could not be found, so we could not ${doing}.`, { cause: e });
      case 'RepoDeactivated':
        return new ApiError('Forbidden', 'This group is switched off for now.', { cause: e });
      case 'RateLimitExceeded':
        return new ApiError('RateLimited', 'Too many requests. Wait a minute and try again.', { cause: e });
      case 'InvalidRequest':
      case 'InvalidSubject':
      case 'InvalidHandle':
        return new ApiError('InvalidRequest', `The server would not accept that, so we could not ${doing}.`, { cause: e });
      case 'ExpiredToken':
      case 'InvalidToken':
      case 'AuthMissing':
      case 'AuthenticationRequired':
        // The site session is still good; it is the grant at the person's PDS that has gone.
        return new ApiError('SocialConsentNeeded', CONSENT_MESSAGE, { cause: e });
      default:
        if (e.status === 413) return new ApiError('PayloadTooLarge', `That is too large to ${doing}.`, { cause: e });
        return new ApiError('UpstreamFailure', `The server could not ${doing} just now. Try again in a moment.`, {
          cause: e,
        });
    }
  }
  return new ApiError('UpstreamFailure', `We could not reach the server to ${doing}. Try again in a moment.`, { cause: error });
}
