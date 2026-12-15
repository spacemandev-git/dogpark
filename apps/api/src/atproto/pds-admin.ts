/**
 * Invite codes on Dog Park's own PDS, through its admin API (HTTP basic auth as `admin`). Sign-up
 * on the PDS needs a code (`PDS_INVITE_REQUIRED=true`), and site admins issue them from the app.
 * This is the one place the API calls the PDS as its administrator; it has a live implementation
 * here and an in-memory one (`memory/pds-admin.ts`) for DEV_AUTH and the tests.
 */

import { ApiError } from '../errors.ts';
import { asXrpcError, originHandler, xrpcProcedure, xrpcQuery, type FetchHandler } from './live/xrpc.ts';

/** An invite code as the PDS reports it. `available` is the code's total uses, not what is left. */
export interface PdsInviteCode {
  code: string;
  available: number;
  disabled: boolean;
  /** `admin` for codes the admin made, or the DID of the account the code was given to. */
  forAccount: string;
  createdBy: string;
  createdAt: number;
  /** Newest first. */
  uses: { usedBy: string; usedAt: number }[];
}

export interface PdsAdmin {
  /** Codes newest first. `cursor` is the one the previous page answered. */
  listInviteCodes(options: { limit: number; cursor?: string }): Promise<{ codes: PdsInviteCode[]; cursor: string | null }>;
  /** Makes a code good for `useCount` accounts and answers it. */
  createInviteCode(useCount: number): Promise<string>;
  disableInviteCode(code: string): Promise<void>;
}

const CODE_MAX = 100;
const DID_MAX = 2048;
const USES_MAX = 10_000;

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

function time(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** One code from the PDS's answer, or null if it is not the shape the lexicon promises. */
export function parsePdsInviteCode(raw: unknown): PdsInviteCode | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const code = str(v.code, CODE_MAX);
  const createdAt = time(v.createdAt);
  if (!code || createdAt === null || typeof v.available !== 'number' || !Number.isInteger(v.available) || v.available < 0) return null;
  const uses: PdsInviteCode['uses'] = [];
  if (Array.isArray(v.uses)) {
    for (const use of v.uses.slice(0, USES_MAX)) {
      const u = use && typeof use === 'object' ? (use as Record<string, unknown>) : {};
      const usedBy = str(u.usedBy, DID_MAX);
      const usedAt = time(u.usedAt);
      if (usedBy?.startsWith('did:') && usedAt !== null) uses.push({ usedBy, usedAt });
    }
  }
  uses.sort((a, b) => b.usedAt - a.usedAt);
  return {
    code,
    available: v.available,
    disabled: v.disabled === true,
    forAccount: str(v.forAccount, DID_MAX) ?? '',
    createdBy: str(v.createdBy, DID_MAX) ?? '',
    createdAt,
    uses,
  };
}

/**
 * A refusal or failure as something a site admin can act on. A 401 from the PDS means the admin
 * password is wrong, which is the operator's to fix: it must never read as the admin's own sign-in
 * having expired, which would sign them out.
 */
function adminError(error: unknown, doing: string): ApiError {
  if (error instanceof ApiError) return error;
  const e = asXrpcError(error);
  if (e?.status === 401 || e?.status === 403) {
    return new ApiError('UpstreamFailure', 'The PDS refused Dog Park’s admin password. The operator needs to set PDS_ADMIN_PASSWORD on the app to the PDS’s own.', { cause: e });
  }
  if (e?.status === 400) return new ApiError('InvalidRequest', `The PDS would not ${doing}: ${e.message.slice(0, 200)}`, { cause: e });
  if (e?.status === 429) return new ApiError('RateLimited', 'The PDS is getting too many requests. Wait a minute and try again.', { cause: e });
  return new ApiError('UpstreamFailure', `We could not reach the PDS to ${doing}. Try again in a moment.`, { cause: error });
}

/** The PDS named in the configuration is called as it is (not through `guardedFetch`): it is ours. */
export function createLivePdsAdmin(pdsUrl: string, adminPassword: string, fetchImpl: typeof fetch = fetch): PdsAdmin {
  const handler: FetchHandler = originHandler(pdsUrl, fetchImpl);
  const auth = { authorization: `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}` };
  return {
    async listInviteCodes({ limit, cursor }) {
      let body: Record<string, unknown>;
      try {
        body = await xrpcQuery(handler, 'com.atproto.admin.getInviteCodes', { sort: 'recent', limit, cursor }, auth);
      } catch (error) {
        throw adminError(error, 'list invite codes');
      }
      const raw = Array.isArray(body.codes) ? body.codes.slice(0, 500) : [];
      const codes = raw.map(parsePdsInviteCode).filter((c): c is PdsInviteCode => c !== null);
      // The PDS answers a cursor even on its last page, so a short page is how the end shows.
      const next = raw.length >= limit ? str(body.cursor, 500) : null;
      return { codes, cursor: next };
    },
    async createInviteCode(useCount) {
      let body: Record<string, unknown>;
      try {
        body = await xrpcProcedure(handler, 'com.atproto.server.createInviteCode', { useCount }, auth);
      } catch (error) {
        throw adminError(error, 'make an invite code');
      }
      const code = str(body.code, CODE_MAX);
      if (!code) throw new ApiError('UpstreamFailure', 'The PDS answered without an invite code. Try again in a moment.');
      return code;
    },
    async disableInviteCode(code) {
      try {
        await xrpcProcedure(handler, 'com.atproto.admin.disableInviteCodes', { codes: [code] }, auth);
      } catch (error) {
        throw adminError(error, 'switch that invite code off');
      }
    },
  };
}
