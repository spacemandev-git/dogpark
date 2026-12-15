/**
 * Who a call is made as. A person's calls go through the OAuth session the site keeps for them
 * (`../people.ts`); the Dog Park service account (the indexer's bot) signs in with its password,
 * because it is Dog Park's own account and has no browser to consent in. Both are an agent: a DID
 * and a fetch handler that sends XRPC to that account's PDS, which `@atproto/lex-space` also takes.
 */

import type { PersonSession } from '../people.ts';
import { checked, type FetchHandler } from './xrpc.ts';

export type ActorAgent = PersonSession;

interface PasswordSession {
  did: string;
  accessJwt: string;
  refreshJwt: string;
}

/**
 * A password session that refreshes itself. A refused refresh (an expired or revoked refresh
 * token) signs in again, so a long-running API never has to be restarted for it.
 */
export async function passwordAgent(pdsUrl: string, identifier: string, password: string): Promise<ActorAgent> {
  const call = (path: string, init: RequestInit) => fetch(new URL(path, pdsUrl), init);
  const signIn = async (): Promise<PasswordSession> => {
    const res = await call('/xrpc/com.atproto.server.createSession', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
    return parseSession(await checked('com.atproto.server.createSession', res));
  };
  let session = await signIn();
  let refreshing: Promise<void> | undefined;
  const refresh = () =>
    (refreshing ??= (async () => {
      try {
        const res = await call('/xrpc/com.atproto.server.refreshSession', {
          method: 'POST',
          headers: { authorization: `Bearer ${session.refreshJwt}` },
        });
        session = parseSession(await checked('com.atproto.server.refreshSession', res));
      } catch {
        session = await signIn();
      }
    })().finally(() => {
      refreshing = undefined;
    }));

  const fetchHandler: FetchHandler = async (path, init) => {
    // Requests are sent at most twice, so a body that is a stream could not be replayed: callers
    // here only send strings and byte arrays.
    const send = () => {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${session.accessJwt}`);
      return call(path, { ...init, headers });
    };
    const res = await send();
    if (res.status !== 400 && res.status !== 401) return res;
    const body = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
    if (body?.error !== 'ExpiredToken' && body?.error !== 'InvalidToken') return res;
    await refresh();
    return send();
  };
  return { did: session.did as ActorAgent['did'], fetchHandler };
}

function parseSession(body: Record<string, unknown>): PasswordSession {
  const { did, accessJwt, refreshJwt } = body;
  if (typeof did !== 'string' || typeof accessJwt !== 'string' || typeof refreshJwt !== 'string') {
    throw new Error('The PDS answered a sign-in without a session.');
  }
  return { did, accessJwt, refreshJwt };
}
