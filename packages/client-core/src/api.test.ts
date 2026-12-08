/** Tests of the typed API client: paths, queries, bodies, auth modes, errors, 401, retries, uploads. */

import { describe, expect, test } from 'bun:test';
import { ApiClient, ApiClientError, isApiError } from './api.ts';
import { createFakePlatform, fakeFile, type FakeHttpHandler } from './testing/fake-platform.ts';

function client(handler: FakeHttpHandler, auth: 'cookie' | 'bearer' = 'bearer') {
  const platform = createFakePlatform({ auth, handler });
  let unauthorized = 0;
  const api = new ApiClient({ platform, baseUrl: 'https://dogpark.test/', getToken: () => 'tok', onUnauthorized: () => unauthorized++ });
  return { api, platform, unauthorized: () => unauthorized };
}

describe('ApiClient', () => {
  test('fills and encodes path parameters, sends the JSON body', async () => {
    const { api, platform } = client(() => ({ body: { status: 'pending' } }));
    const res = await api.call('POST /api/groups/:did/join', { params: { did: 'did:plc:a/b' }, body: { message: 'hi' } });
    expect(res.status).toBe('pending');
    const req = platform.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://dogpark.test/api/groups/did%3Aplc%3Aa%2Fb/join');
    expect(req.body).toBe(JSON.stringify({ message: 'hi' }));
    expect(req.headers['content-type']).toBe('application/json');
  });

  test('encodes the query and leaves out undefined values', async () => {
    const { api, platform } = client(() => ({ body: { users: [] } }));
    await api.call('GET /api/users/search', { query: { q: 'a b&c', groupDid: undefined, limit: 5 } });
    expect(platform.requests[0]!.url).toBe('https://dogpark.test/api/users/search?q=a%20b%26c&limit=5');
    await api.call('GET /api/groups/search');
    expect(platform.requests[1]!.url).toBe('https://dogpark.test/api/groups/search');
  });

  test('bearer mode sends the token and omits cookies; cookie mode includes cookies and no token', async () => {
    const bearer = client(() => ({ body: { ok: true } }), 'bearer');
    await bearer.api.call('POST /api/auth/logout');
    expect(bearer.platform.requests[0]!.headers.authorization).toBe('Bearer tok');
    expect(bearer.platform.requests[0]!.credentials).toBe('omit');
    const cookie = client(() => ({ body: { ok: true } }), 'cookie');
    await cookie.api.call('POST /api/auth/logout');
    expect(cookie.platform.requests[0]!.headers.authorization).toBeUndefined();
    expect(cookie.platform.requests[0]!.credentials).toBe('include');
  });

  test('errors carry the server code and message', async () => {
    const { api } = client(() => ({ status: 403, body: { error: 'OutsideArea', message: 'Not in the area.' } }));
    const error = await api.call('POST /api/posts', { body: { groupDid: 'did:plc:g', text: 'x' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('OutsideArea');
    expect((error as ApiClientError).message).toBe('Not in the area.');
    expect((error as ApiClientError).status).toBe(403);
  });

  test('a body without a known code falls back to the status', async () => {
    const { api } = client(() => ({ status: 409, body: { error: 'Weird' } }));
    const error = await api.call('POST /api/auth/logout').catch((e: unknown) => e);
    expect(isApiError(error, 'Conflict')).toBe(true);
    expect((error as Error).message.length).toBeGreaterThan(0);
  });

  test('a 401 reports the session as gone', async () => {
    const t = client(() => ({ status: 401, body: { error: 'AuthRequired', message: 'Sign in.' } }));
    await expect(t.api.call('GET /api/me')).rejects.toMatchObject({ code: 'AuthRequired' });
    expect(t.unauthorized()).toBe(1);
  });

  test('reads are retried after a network failure; writes are not', async () => {
    const t = client(() => ({ body: { ok: true } }));
    t.platform.failNetwork(1);
    const me = await t.api.call('GET /api/push/config').catch((e: unknown) => e);
    expect(me).toEqual({ ok: true });
    expect(t.platform.requests.length).toBe(2);

    t.platform.failNetwork(1);
    const error = await t.api.call('POST /api/auth/logout').catch((e: unknown) => e);
    expect(isApiError(error, 'NetworkError')).toBe(true);
    expect(t.platform.requests.length).toBe(3);
  });

  test('a 503 on a write is not retried', async () => {
    let n = 0;
    const t = client(() => ({ status: n++ === 0 ? 503 : 200, body: { ok: true } }));
    await expect(t.api.call('POST /api/reports', { body: { groupDid: 'g', subject: 's', reason: 'spam' } })).rejects.toMatchObject({ code: 'UpstreamFailure' });
    expect(t.platform.requests.length).toBe(1);
  });

  test('multipart upload reports progress and sends the fields', async () => {
    const t = client(() => ({ body: { id: 'm1', status: 'ready' } }));
    const progress: number[] = [];
    await t.api.uploadMedia({ file: fakeFile('a.png', 'image/png', new Uint8Array(10)), scopeKind: 'group', scopeId: 'did:plc:g' }, (p) => progress.push(p.sent));
    const body = t.platform.requests[0]!.body as { kind: string; fields: Record<string, string> };
    expect(body.kind).toBe('multipart');
    expect(body.fields).toEqual({ scopeKind: 'group', scopeId: 'did:plc:g' });
    expect(progress).toEqual([5, 10]);
  });

  test('types: wrong routes, params, bodies and queries do not compile', () => {
    const { api } = client(() => ({ body: {} }));
    const never = () => {
      // @ts-expect-error unknown route
      void api.call('GET /api/nope');
      // @ts-expect-error missing path params
      void api.call('POST /api/groups/:did/join', { body: {} });
      // @ts-expect-error wrong param name
      void api.call('GET /api/groups/:did', { params: { id: 'x' } });
      // @ts-expect-error wrong body field type
      void api.call('POST /api/groups/:did/join', { params: { did: 'x' }, body: { message: 1 } });
      // @ts-expect-error required query missing
      void api.call('GET /api/embed');
      // @ts-expect-error body on a route that takes none
      void api.call('GET /api/me', { body: { x: 1 } });
      // @ts-expect-error the upload routes are not JSON routes
      void api.call('POST /api/media', { body: {} as never });
    };
    expect(typeof never).toBe('function');
  });
});
