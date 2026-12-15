/** Tests for the site admin gate and the invite code routes, against the in-memory PDS admin. */

import { describe, expect, test } from 'bun:test';
import type { MeResponse, SiteInviteCode } from '@dogpark/shared';
import { memoryDidFor } from '../atproto/memory/index.ts';
import { createHarness } from '../testing/harness.ts';

const ADMIN_DID = memoryDidFor('root.test');

async function setup(options: { pdsAdmin?: null; admins?: string } = {}) {
  const h = await createHarness({ env: { SITE_ADMIN_DIDS: options.admins ?? ADMIN_DID }, ...(options.pdsAdmin === null ? { pdsAdmin: null } : {}) });
  const root = await h.user('root');
  const ana = await h.user('ana');
  return { h, root, ana };
}

describe('who is a site admin', () => {
  test('GET /api/me says so for the DIDs in SITE_ADMIN_DIDS and nobody else', async () => {
    const { h, root, ana } = await setup();
    expect(root.did).toBe(ADMIN_DID);
    expect(((await h.request('GET', '/api/me', { token: root.token })).body as MeResponse).siteAdmin).toBe(true);
    expect(((await h.request('GET', '/api/me', { token: ana.token })).body as MeResponse).siteAdmin).toBe(false);
  });

  test('an empty SITE_ADMIN_DIDS makes nobody one', async () => {
    const { h, root } = await setup({ admins: '' });
    expect(((await h.request('GET', '/api/me', { token: root.token })).body as MeResponse).siteAdmin).toBe(false);
    expect((await h.request('GET', '/api/admin/invite-codes', { token: root.token })).status).toBe(403);
  });

  test('a malformed SITE_ADMIN_DIDS stops the API at boot', async () => {
    await expect(createHarness({ env: { SITE_ADMIN_DIDS: 'root.test' } })).rejects.toThrow(/SITE_ADMIN_DIDS/);
  });

  test('every invite route refuses someone signed out, and a signed-in non-admin with 403', async () => {
    const { h, ana } = await setup();
    const routes = [
      ['GET', '/api/admin/invite-codes', undefined],
      ['POST', '/api/admin/invite-codes', {}],
      ['POST', '/api/admin/invite-codes/disable', { code: 'anything' }],
    ] as const;
    for (const [method, path, body] of routes) {
      expect((await h.request(method, path, body === undefined ? {} : { body })).status).toBe(401);
      const res = await h.request(method, path, { token: ana.token, ...(body === undefined ? {} : { body }) });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Forbidden');
    }
    expect((await h.pdsAdmin!.listInviteCodes({ limit: 10 })).codes).toHaveLength(0);
  });

  test('a site admin who has not finished onboarding is refused until they have', async () => {
    const h = await createHarness({ env: { SITE_ADMIN_DIDS: memoryDidFor('newbie.test') } });
    const newbie = await h.user('newbie', { onboard: false });
    expect((await h.request('GET', '/api/admin/invite-codes', { token: newbie.token })).body.error).toBe('NotOnboarded');
  });
});

describe('invite codes', () => {
  test('a site admin makes a code with a note, and sees it listed with who made it', async () => {
    const { h, root } = await setup();
    const made = await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { note: '  For Priya from the run club  ' } });
    expect(made.status).toBe(200);
    const code = made.body.code as SiteInviteCode;
    expect(code).toMatchObject({ status: 'available', useCount: 1, uses: [], note: 'For Priya from the run club', createdBy: { did: root.did, handle: root.handle } });
    expect(code.createdAt).toBe(h.clock.now);

    const list = await h.request('GET', '/api/admin/invite-codes', { token: root.token });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect(list.body.cursor).toBeNull();
    expect(list.body.codes).toEqual([code]);
  });

  test('the note is sealed at rest, not stored as text', async () => {
    const { h, root } = await setup();
    const made = await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { note: 'priya@example.com' } });
    const row = h.index.getSecret(`invite-note:${made.body.code.code}`);
    expect(row).toBeDefined();
    expect(row!.value).not.toContain('priya');
  });

  test('useCount defaults to 1, takes up to 100, and refuses anything else', async () => {
    const { h, root } = await setup();
    const many = await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { useCount: 100 } });
    expect(many.body.code.useCount).toBe(100);
    for (const useCount of [0, 101, 2.5, '3']) {
      const res = await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { useCount } });
      expect(res.status).toBe(400);
    }
    const long = await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { note: 'x'.repeat(201) } });
    expect(long.status).toBe(400);
    expect((await h.pdsAdmin!.listInviteCodes({ limit: 10 })).codes).toHaveLength(1);
  });

  test('status follows uses and disabling, and uses name who signed up', async () => {
    const { h, root, ana } = await setup();
    const one = (await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: {} })).body.code.code as string;
    h.clock.now += 1000;
    const two = (await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: { useCount: 2 } })).body.code.code as string;
    h.clock.now += 1000;
    const three = (await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: {} })).body.code.code as string;

    h.pdsAdmin!.redeem(one, ana.did);
    h.pdsAdmin!.redeem(two, ana.did);
    const disabled = await h.request('POST', '/api/admin/invite-codes/disable', { token: root.token, body: { code: three } });
    expect(disabled.status).toBe(200);

    const codes = (await h.request('GET', '/api/admin/invite-codes', { token: root.token })).body.codes as SiteInviteCode[];
    expect(codes.map((c) => [c.code, c.status])).toEqual([
      [three, 'disabled'],
      [two, 'available'],
      [one, 'used'],
    ]);
    expect(codes[2]!.uses).toEqual([{ user: { did: ana.did, handle: ana.handle, displayName: 'ana', avatarUrl: '' }, usedAt: h.clock.now }]);
    expect(() => h.pdsAdmin!.redeem(three, ana.did)).toThrow();
  });

  test('a code made outside Dog Park lists with no note and no maker', async () => {
    const { h, root } = await setup();
    h.pdsAdmin!.seed({ code: 'pds-dogpark-space-abcde-fghij', available: 1, disabled: false, forAccount: 'admin', createdBy: 'admin', createdAt: h.clock.now - 5000, uses: [] });
    const codes = (await h.request('GET', '/api/admin/invite-codes', { token: root.token })).body.codes as SiteInviteCode[];
    expect(codes).toEqual([{ code: 'pds-dogpark-space-abcde-fghij', status: 'available', useCount: 1, uses: [], createdAt: h.clock.now - 5000, note: '', createdBy: null }]);
  });

  test('pages with a cursor', async () => {
    const { h, root } = await setup();
    for (let i = 0; i < 3; i++) {
      await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: {} });
      h.clock.now += 1000;
    }
    const first = await h.request('GET', '/api/admin/invite-codes', { token: root.token, query: { limit: '2' } });
    expect(first.body.codes).toHaveLength(2);
    expect(first.body.cursor).toBeString();
    const second = await h.request('GET', '/api/admin/invite-codes', { token: root.token, query: { limit: '2', cursor: first.body.cursor } });
    expect(second.body.codes).toHaveLength(1);
    expect(second.body.cursor).toBeNull();
    expect((await h.request('GET', '/api/admin/invite-codes', { token: root.token, query: { limit: '500' } })).status).toBe(400);
  });

  test('disable checks the shape of the code', async () => {
    const { h, root } = await setup();
    for (const code of ['', 'not a code', 'x'.repeat(101)]) {
      expect((await h.request('POST', '/api/admin/invite-codes/disable', { token: root.token, body: { code } })).status).toBe(400);
    }
  });

  test('without the PDS admin password a site admin gets 503 Unavailable, and others still 403', async () => {
    const { h, root, ana } = await setup({ pdsAdmin: null });
    const res = await h.request('GET', '/api/admin/invite-codes', { token: root.token });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Unavailable');
    expect(res.body.message).toContain('PDS_ADMIN_PASSWORD');
    expect((await h.request('POST', '/api/admin/invite-codes', { token: root.token, body: {} })).status).toBe(503);
    expect((await h.request('GET', '/api/admin/invite-codes', { token: ana.token })).status).toBe(403);
  });
});
