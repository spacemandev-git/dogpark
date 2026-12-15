/**
 * Site admin: invite codes to Dog Park's own PDS, whose sign-up needs one. Only the DIDs in
 * `SITE_ADMIN_DIDS` get past `requireSiteAdmin`; the codes themselves are the PDS's, reached through
 * `PdsAdmin`. What Dog Park adds is a note of who each code is for and which admin made it, sealed
 * in `kv_secret` under the code (a note may name a person, and the table needs no new column).
 */

import { INVITE_CODE_MAX_USES, INVITE_NOTE_MAX, type InviteCodeStatus, type SiteInviteCode } from '@dogpark/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { PdsAdmin, PdsInviteCode } from '../atproto/pds-admin.ts';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { forbidden, invalid, unavailable } from '../errors.ts';
import { userSummary } from '../domain/views.ts';
import { readJson, readQuery } from '../http/validate.ts';

const NOTE_PURPOSE = 'invite-note';
const noteKey = (code: string) => `${NOTE_PURPOSE}:${code}`;
const CODE_RE = /^[A-Za-z0-9-]{1,100}$/;

interface StoredNote {
  note: string;
  /** DID of the site admin who made the code. */
  by: string;
}

export function isSiteAdmin(deps: Pick<Deps, 'config'>, did: string): boolean {
  return deps.config.siteAdminDids.includes(did);
}

function statusOf(code: PdsInviteCode): InviteCodeStatus {
  if (code.disabled) return 'disabled';
  return code.uses.length >= code.available ? 'used' : 'available';
}

/** `pdsAdmin` is null when the API has no PDS admin password: every route then answers 503 to a site admin. */
export function siteAdminRoutes(deps: Deps, auth: AuthMiddleware, pdsAdmin: PdsAdmin | null): Hono<AppEnv> {
  const { index, secrets, now } = deps;
  const app = new Hono<AppEnv>();

  // The gate comes before the configuration check, so nobody else learns how this server is set up.
  const requireSiteAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!isSiteAdmin(deps, c.var.viewer.did)) throw forbidden('Only Dog Park’s site admins can manage invite codes.');
    await next();
  };
  const admin = (): PdsAdmin => {
    if (!pdsAdmin) throw unavailable('Invite codes can’t be managed from here yet: the app has no admin password for its PDS (PDS_ADMIN_PASSWORD).');
    return pdsAdmin;
  };

  const readNote = async (code: string): Promise<StoredNote | null> => {
    const row = index.getSecret(noteKey(code));
    if (!row) return null;
    const json = await secrets.open(NOTE_PURPOSE, row.value);
    if (!json) return null;
    try {
      const v = JSON.parse(json) as Partial<StoredNote>;
      return { note: typeof v.note === 'string' ? v.note : '', by: typeof v.by === 'string' ? v.by : '' };
    } catch {
      return null;
    }
  };

  const view = async (code: PdsInviteCode): Promise<SiteInviteCode> => {
    const stored = await readNote(code.code);
    return {
      code: code.code,
      status: statusOf(code),
      useCount: code.available,
      uses: code.uses.map((u) => ({ user: userSummary(index, u.usedBy), usedAt: u.usedAt })),
      createdAt: code.createdAt,
      note: stored?.note ?? '',
      createdBy: stored?.by ? userSummary(index, stored.by) : null,
    };
  };

  app.get('/api/admin/invite-codes', auth.requireOnboarded, requireSiteAdmin, async (c) => {
    const query = readQuery(c);
    const limit = query.optInt('limit', { min: 1, max: 200 }) ?? 50;
    const cursor = query.optString('cursor', { max: 500 });
    const page = await admin().listInviteCodes({ limit, ...(cursor ? { cursor } : {}) });
    c.header('Cache-Control', 'no-store');
    return c.json({ codes: await Promise.all(page.codes.map(view)), cursor: page.cursor });
  });

  app.post('/api/admin/invite-codes', auth.requireOnboarded, requireSiteAdmin, async (c) => {
    const body = await readJson(c);
    const useCount = body.optInt('useCount', { min: 1, max: INVITE_CODE_MAX_USES }) ?? 1;
    const note = body.optString('note', { max: INVITE_NOTE_MAX }) ?? '';
    const by = c.var.viewer.did;
    const code = await admin().createInviteCode(useCount);
    const createdAt = now();
    // The code exists on the PDS whatever happens next; a note that fails to save only loses the note.
    await index
      .putSecret({ key: noteKey(code), value: await secrets.seal(NOTE_PURPOSE, JSON.stringify({ note, by } satisfies StoredNote)), expiresAt: 0 })
      .catch((error: unknown) => deps.log.warn('could not keep an invite code note', { error }));
    deps.log.info('invite code created', { by, useCount });
    const made: SiteInviteCode = { code, status: 'available', useCount, uses: [], createdAt, note, createdBy: userSummary(index, by) };
    return c.json({ code: made });
  });

  app.post('/api/admin/invite-codes/disable', auth.requireOnboarded, requireSiteAdmin, async (c) => {
    const body = await readJson(c);
    const code = body.string('code', { max: 100 });
    if (!CODE_RE.test(code)) throw invalid('That is not an invite code.');
    await admin().disableInviteCode(code);
    deps.log.info('invite code disabled', { by: c.var.viewer.did });
    return c.json({ ok: true as const });
  });

  return app;
}
