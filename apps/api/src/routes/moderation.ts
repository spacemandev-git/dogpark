/** Reports, hiding content (the group's `!takedown` label), and the moderation queue. */

import { isDid, NSID, parseRecordUri, REPORT_REASONS, type ModSubject } from '@dogpark/shared';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { invalid, notFound } from '../errors.ts';
import { canReadGroup, isMember, requireGroup, requirePower } from '../domain/access.ts';
import { excerpt } from '../domain/content.ts';
import { userSummary } from '../domain/views.ts';
import { readJson } from '../http/validate.ts';

const HIDEABLE = new Set<string>([NSID.post, NSID.comment, NSID.message]);

export function moderationRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, gateway } = deps;
  const app = new Hono<AppEnv>();

  /** The indexed post, comment or channel message at `uri`, if any. */
  const contentAt = async (uri: string) => {
    const ref = parseRecordUri(uri);
    if (!ref || !HIDEABLE.has(ref.collection)) return null;
    const row =
      ref.collection === NSID.post
        ? await index.getPost(uri)
        : ref.collection === NSID.comment
          ? await index.getComment(uri)
          : await index.getChannelMessage(uri);
    return row && row.groupDid === ref.authority ? { ref, row } : null;
  };

  app.post('/api/reports', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const group = requireGroup(index, body.did('groupDid'));
    if (!canReadGroup(index, group, actor)) throw notFound('That group');
    const subject = body.string('subject', { max: 1024 });
    const reason = body.oneOf('reason', REPORT_REASONS);
    const text = body.optString('text', { max: 2000 });
    if (isDid(subject)) {
      if (!isMember(index, group.did, subject)) throw notFound('That member');
    } else {
      const found = await contentAt(subject);
      if (!found || found.ref.authority !== group.did) throw notFound('That post');
    }
    await gateway.submitReport({ actor, groupDid: group.did, subject, reason, ...(text ? { text } : {}) });
    return c.json({ ok: true as const });
  });

  app.post('/api/moderation/hide', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const uri = body.string('uri', { max: 1024 });
    const hidden = body.bool('hidden');
    const found = await contentAt(uri);
    if (!found) throw notFound('That post');
    requirePower(index, found.ref.authority, actor, 'moderate');
    await gateway.setTakedown({ actor, groupDid: found.ref.authority, uri, hidden });
    await index.setHidden(uri, hidden);
    return c.json({ ok: true as const });
  });

  app.get('/api/groups/:did/moderation/queue', auth.requireOnboarded, async (c) => {
    const groupDid = c.req.param('did');
    if (!isDid(groupDid)) throw notFound('That group');
    const group = requireGroup(index, groupDid);
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'moderate');
    const items = await gateway.listModQueue({ actor, groupDid: group.did });
    const subjects: ModSubject[] = [];
    for (const item of items) {
      if (isDid(item.subject)) {
        subjects.push({ ...item, author: userSummary(index, item.subject), excerpt: '', hidden: false });
        continue;
      }
      const found = await contentAt(item.subject);
      subjects.push({
        ...item,
        author: found ? userSummary(index, found.row.authorDid) : null,
        excerpt: found ? excerpt(found.row.text) : '',
        hidden: found?.row.hidden ?? false,
      });
    }
    return c.json({ subjects });
  });

  app.post('/api/moderation/resolve', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const group = requireGroup(index, body.did('groupDid'));
    requirePower(index, group.did, actor, 'moderate');
    const subject = body.string('subject', { max: 1024 });
    if (!isDid(subject) && !parseRecordUri(subject)) throw invalid('That is not something that can be reported.');
    await gateway.resolveModSubject({ actor, groupDid: group.did, subject });
    return c.json({ ok: true as const });
  });

  return app;
}
