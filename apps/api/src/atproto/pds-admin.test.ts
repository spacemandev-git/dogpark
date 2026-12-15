/** Tests for the live PDS admin client: what it sends, how it reads the PDS's answers, and its errors. */

import { describe, expect, test } from 'bun:test';
import { ApiError } from '../errors.ts';
import { createLivePdsAdmin, parsePdsInviteCode } from './pds-admin.ts';

interface Sent {
  url: URL;
  init: RequestInit;
}

function fakePds(answer: (url: URL, init: RequestInit) => Response) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    sent.push({ url, init: init ?? {} });
    return answer(url, init ?? {});
  }) as typeof fetch;
  return { sent, admin: createLivePdsAdmin('https://pds.example.com', 'hunter2', fetchImpl) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const BASIC = `Basic ${Buffer.from('admin:hunter2').toString('base64')}`;

const CODE = {
  code: 'pds-dogpark-space-abcde-fghij',
  available: 2,
  disabled: false,
  forAccount: 'admin',
  createdBy: 'admin',
  createdAt: '2026-12-01T10:00:00.000Z',
  uses: [
    { usedBy: 'did:plc:older', usedAt: '2026-12-02T10:00:00.000Z' },
    { usedBy: 'did:plc:newer', usedAt: '2026-12-03T10:00:00.000Z' },
  ],
};

describe('live PDS admin', () => {
  test('creates a code with basic auth as admin', async () => {
    const { sent, admin } = fakePds(() => json({ code: 'pds-dogpark-space-zzzzz-yyyyy' }));
    expect(await admin.createInviteCode(3)).toBe('pds-dogpark-space-zzzzz-yyyyy');
    expect(sent[0]!.url.pathname).toBe('/xrpc/com.atproto.server.createInviteCode');
    expect(sent[0]!.init.method).toBe('POST');
    expect((sent[0]!.init.headers as Record<string, string>).authorization).toBe(BASIC);
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ useCount: 3 });
  });

  test('lists newest first with sort, limit and cursor, and parses each code', async () => {
    const { sent, admin } = fakePds(() => json({ codes: [CODE, { code: 42 }], cursor: 'next' }));
    const page = await admin.listInviteCodes({ limit: 2, cursor: 'abc' });
    const url = sent[0]!.url;
    expect(url.pathname).toBe('/xrpc/com.atproto.admin.getInviteCodes');
    expect(Object.fromEntries(url.searchParams)).toEqual({ sort: 'recent', limit: '2', cursor: 'abc' });
    // The malformed one is skipped, but the page was full, so there may be more.
    expect(page.cursor).toBe('next');
    expect(page.codes).toEqual([
      {
        code: CODE.code,
        available: 2,
        disabled: false,
        forAccount: 'admin',
        createdBy: 'admin',
        createdAt: Date.parse(CODE.createdAt),
        uses: [
          { usedBy: 'did:plc:newer', usedAt: Date.parse('2026-12-03T10:00:00.000Z') },
          { usedBy: 'did:plc:older', usedAt: Date.parse('2026-12-02T10:00:00.000Z') },
        ],
      },
    ]);
  });

  test('a short page is the last, whatever cursor the PDS sends', async () => {
    const { admin } = fakePds(() => json({ codes: [CODE], cursor: 'still-one' }));
    expect((await admin.listInviteCodes({ limit: 50 })).cursor).toBeNull();
  });

  test('disables one code by name', async () => {
    const { sent, admin } = fakePds(() => new Response(null, { status: 200 }));
    await admin.disableInviteCode('pds-dogpark-space-abcde-fghij');
    expect(sent[0]!.url.pathname).toBe('/xrpc/com.atproto.admin.disableInviteCodes');
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ codes: ['pds-dogpark-space-abcde-fghij'] });
  });

  test('a wrong admin password is the operator’s problem, never an expired sign-in', async () => {
    const { admin } = fakePds(() => json({ error: 'AuthenticationRequired', message: 'bad' }, 401));
    const error = await admin.createInviteCode(1).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('UpstreamFailure');
    expect((error as ApiError).message).toContain('PDS_ADMIN_PASSWORD');
  });

  test('a PDS that cannot be reached is an UpstreamFailure', async () => {
    const admin = createLivePdsAdmin('https://pds.example.com', 'x', (() => Promise.reject(new Error('down'))) as unknown as typeof fetch);
    const error = await admin.listInviteCodes({ limit: 1 }).catch((e: unknown) => e);
    expect((error as ApiError).code).toBe('UpstreamFailure');
  });

  test('an answer without a code is refused', async () => {
    const { admin } = fakePds(() => json({}));
    await expect(admin.createInviteCode(1)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('parsePdsInviteCode', () => {
  test('refuses what is not a code, and drops uses that are not well formed', () => {
    expect(parsePdsInviteCode(null)).toBeNull();
    expect(parsePdsInviteCode({ ...CODE, createdAt: 'yesterday' })).toBeNull();
    expect(parsePdsInviteCode({ ...CODE, available: -1 })).toBeNull();
    expect(parsePdsInviteCode({ ...CODE, code: 'x'.repeat(101) })).toBeNull();
    const parsed = parsePdsInviteCode({ ...CODE, uses: [{ usedBy: 'not-a-did', usedAt: CODE.createdAt }, 'junk', { usedBy: 'did:plc:a', usedAt: CODE.createdAt }] });
    expect(parsed!.uses).toEqual([{ usedBy: 'did:plc:a', usedAt: Date.parse(CODE.createdAt) }]);
  });
});
