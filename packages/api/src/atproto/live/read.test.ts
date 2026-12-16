/**
 * Reading a space as the service account, against a local group host and members' servers that
 * misbehave: one member's server failing, or sending without end, leaves that member unread and
 * the rest of the space read, instead of failing the whole read.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { NSID, SELF } from '@dogpark/shared';
import { guardedFetch } from '../../embed/ssrf.ts';
import type { ActorAgent } from './agents.ts';
import { createSpaceReading } from './read.ts';

const GROUP = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const FAILING = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const ENDLESS = 'did:plc:dddddddddddddddddddddddd';
const NO_KEY = 'did:plc:eeeeeeeeeeeeeeeeeeeeeeee';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A P-256 public key as a DID document's multikey: what a member's document names for the space's key exchange. */
async function p256Multikey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const compressed = Uint8Array.from([0x80, 0x24, raw[64]! % 2 ? 3 : 2, ...raw.slice(1, 33)]);
  let v = BigInt(`0x${Buffer.from(compressed).toString('hex')}`);
  let out = '';
  while (v > 0n) {
    out = BASE58[Number(v % 58n)] + out;
    v /= 58n;
  }
  return `z${out}`;
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
const writer = (repo: string) => ({ $type: 'com.atproto.space.defs#repoWrite', repo, repoRev: '3jzfcijpj2z2a', data: { $bytes: 'AAAA' }, spaceRev: '3jzfcijpj2z2a' });

let host: ReturnType<typeof Bun.serve>;
let members: ReturnType<typeof Bun.serve>;
let key = '';

beforeAll(async () => {
  key = await p256Multikey();
  // Each member's server: one answers with an error, one with a body that never ends.
  members = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      if (req.headers.get('host')?.startsWith('endless.test')) {
        return new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(64 * 1024)) }), { headers: { 'content-type': 'application/vnd.ipld.car' } });
      }
      return Response.json({ error: 'InternalServerError', message: 'Down for now.' }, { status: 500 });
    },
  });
  const doc = (id: string, pds: string, kem = true) => ({
    '@context': ['https://www.w3.org/ns/did/v1'],
    id,
    verificationMethod: [
      { id: `${id}#atproto`, type: 'Multikey', controller: id, publicKeyMultibase: key },
      ...(kem ? [{ id: `${id}#atproto_kem`, type: 'Multikey', controller: id, publicKeyMultibase: key }] : []),
    ],
    service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }],
  });
  // The group host, which is also the PLC directory here.
  host = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const own = `http://127.0.0.1:${host.port}`;
      if (path === `/${GROUP}`) return Response.json(doc(GROUP, own));
      if (path === `/${FAILING}`) return Response.json(doc(FAILING, `http://failing.test:${members.port}`));
      if (path === `/${ENDLESS}`) return Response.json(doc(ENDLESS, `http://endless.test:${members.port}`));
      if (path === `/${NO_KEY}`) return Response.json(doc(NO_KEY, `http://failing.test:${members.port}`, false));
      if (path.endsWith('getDelegationToken')) return Response.json({ token: 'x.y.z' });
      if (path.endsWith('authorizeSpaceSync')) {
        const body = (await req.json()) as { space: string; credentialKey: string };
        const now = Math.floor(Date.now() / 1000);
        const header = b64({ typ: 'atproto-space-credential+jwt', alg: 'ES256', kid: '#atproto' });
        const claims = b64({ iss: GROUP, sub: body.space, iat: now, exp: now + 3600, jti: 'j', cnf: { kid: body.credentialKey } });
        return Response.json({ credential: `${header}.${claims}.${Buffer.alloc(64, 1).toString('base64url')}`, spaceRev: '3jzfcijpj2z2a' });
      }
      if (path.endsWith('listWriters')) return Response.json({ repos: [writer(FAILING), writer(ENDLESS), writer(NO_KEY)] });
      return Response.json({ error: 'NotFound', message: 'No.' }, { status: 404 });
    },
  });
});

afterAll(async () => {
  await host.stop(true);
  await members.stop(true);
});

describe('reading a space', () => {
  test('a member whose server fails, sends too much or names no key is left unread, and the read goes on', async () => {
    const base = `http://127.0.0.1:${host.port}`;
    const service = { did: 'did:plc:cccccccccccccccccccccccc', fetchHandler: (p: string, init: RequestInit) => fetch(base + p, init) } as unknown as ActorAgent;
    const outward = guardedFetch(new Set([`127.0.0.1:${host.port}`]), { resolve: async () => ['127.0.0.1'], allow: () => true }, { maxBytes: 1024 * 1024 });
    const reading = createSpaceReading(service, base, true, outward);
    const unread = new Set<string>();
    const records = [];
    for await (const rec of reading.records({ authority: GROUP, type: NSID.boardSpace, skey: SELF }, unread)) records.push(rec);
    expect(records).toEqual([]);
    expect([...unread].sort()).toEqual([FAILING, ENDLESS, NO_KEY].sort());
  });
});
