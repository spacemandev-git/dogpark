/** The site's identity and the admissions it signs: what the group host checks, held here without one. */

import { describe, expect, test } from 'bun:test';
import {
  ADMISSION_LXM,
  ADMISSION_TTL_SECONDS,
  asFounder,
  isLowS,
  p256Multibase,
  parseSiteKey,
  readAdmission,
  signAdmission,
  siteDidDocument,
  siteDidFor,
  type SiteKey,
} from './admission.ts';

async function newKey(): Promise<SiteKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return parseSiteKey(JSON.stringify({ ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid: 'k1' }));
}

const SITE = 'did:web:dogpark.space';
const HOST = 'did:web:groups.dogpark.space';
const MEMBER = 'did:plc:member0000000000000000000';
const NOW = Date.UTC(2026, 11, 11, 12);
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const part = (token: string, i: number) => JSON.parse(Buffer.from(token.split('.')[i]!, 'base64url').toString()) as Record<string, unknown>;

describe("the site's identity", () => {
  test('did:web from PUBLIC_URL, with the port escaped', () => {
    expect(siteDidFor('https://dogpark.space')).toBe('did:web:dogpark.space');
    expect(siteDidFor('https://test.dogpark.space/')).toBe('did:web:test.dogpark.space');
    expect(siteDidFor('https://app.dogpark.internal:2443')).toBe('did:web:app.dogpark.internal%3A2443');
  });

  test('the key is checked for shape, and an error never repeats it', async () => {
    const key = await newKey();
    expect(Object.keys(key).sort()).toEqual(['crv', 'd', 'kty', 'x', 'y']);
    const secret = JSON.stringify({ ...key, crv: 'P-384' });
    for (const raw of ['not json', secret, JSON.stringify({ ...key, d: undefined }), JSON.stringify({ ...key, x: 'short' })]) {
      let message = '';
      try {
        parseSiteKey(raw);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toStartWith('SITE_DID_PRIVATE_JWK');
      expect(message).not.toContain(key.d);
    }
  });

  test('the DID document names the public key as one #atproto Multikey: 0x80 0x24 and the compressed point', async () => {
    const key = await newKey();
    const doc = siteDidDocument(SITE, key);
    expect(doc.id).toBe(SITE);
    expect(doc['@context']).toEqual(['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1']);
    expect(doc.verificationMethod).toEqual([{ id: `${SITE}#atproto`, type: 'Multikey', controller: SITE, publicKeyMultibase: p256Multibase(key) }]);
    expect(JSON.stringify(doc)).not.toContain(key.d);
    // Decode base58btc and check the bytes.
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    const encoded = p256Multibase(key);
    expect(encoded[0]).toBe('z');
    let n = 0n;
    for (const c of encoded.slice(1)) n = n * 58n + BigInt(alphabet.indexOf(c));
    const bytes = Buffer.from(n.toString(16).padStart(70, '0'), 'hex');
    const y = Buffer.from(key.y, 'base64url');
    expect([...bytes.subarray(0, 2)]).toEqual([0x80, 0x24]);
    expect(bytes[2]).toBe(y[31]! % 2 === 0 ? 0x02 : 0x03);
    expect(bytes.subarray(3).toString('base64url')).toBe(key.x);
  });
});

describe('an admission', () => {
  test('ES256, from the site to the host, for redeemAdmission and this member only, ten minutes', async () => {
    const key = await newKey();
    const token = await signAdmission({ key, iss: SITE, aud: HOST, sub: MEMBER, now: NOW });
    expect(part(token, 0)).toEqual({ alg: 'ES256', typ: 'JWT' });
    const claims = part(token, 1);
    expect(claims).toMatchObject({ iss: SITE, aud: HOST, sub: MEMBER, lxm: ADMISSION_LXM, iat: NOW / 1000, exp: NOW / 1000 + 600 });
    expect(ADMISSION_TTL_SECONDS).toBe(600);
    expect(Buffer.from(String(claims.jti), 'base64url')).toHaveLength(16);
    expect(Object.keys(claims).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'lxm', 'sub']);
    expect(token).not.toContain(key.d);
    // Each one is new.
    const again = await signAdmission({ key, iss: SITE, aud: HOST, sub: MEMBER, now: NOW });
    expect(part(again, 1).jti).not.toBe(claims.jti);
  });

  test('every signature is low-S (WebCrypto gives either half; atproto refuses the high one)', async () => {
    const key = await newKey();
    for (let i = 0; i < 64; i++) {
      const token = await signAdmission({ key, iss: SITE, aud: HOST, sub: MEMBER, now: NOW + i });
      const signature = new Uint8Array(Buffer.from(token.split('.')[2]!, 'base64url'));
      expect(signature).toHaveLength(64);
      expect(isLowS(signature)).toBe(true);
    }
  });

  test('the host takes it from the member it names, and from nobody else', async () => {
    const key = await newKey();
    const expect_ = { key, iss: SITE, aud: HOST, caller: MEMBER, now: NOW + 1000 };
    const token = await signAdmission({ key, iss: SITE, aud: HOST, sub: MEMBER, now: NOW });
    expect(await readAdmission(token, expect_)).toMatchObject({ ok: true, claims: { sub: MEMBER } });
    expect(await readAdmission(token, { ...expect_, caller: 'did:plc:someoneelse00000000000000' })).toEqual({ ok: false, error: 'AdmissionForAnother' });
  });

  test('the host refuses it expired, for another host, from another site, under another key, or with a high-S signature', async () => {
    const key = await newKey();
    const base = { key, iss: SITE, aud: HOST, caller: MEMBER, now: NOW };
    const token = await signAdmission({ key, iss: SITE, aud: HOST, sub: MEMBER, now: NOW });
    const refused = { ok: false, error: 'InvalidAdmission' } as const;
    expect(await readAdmission(token, { ...base, now: NOW + 600_000 })).toEqual(refused);
    expect(await readAdmission(token, { ...base, aud: 'did:web:groups.example.com' })).toEqual(refused);
    expect(await readAdmission(token, { ...base, iss: 'did:web:stranger.example.com' })).toEqual(refused);
    expect(await readAdmission(token, { ...base, key: await newKey() })).toEqual(refused);
    expect(await readAdmission('not.a.token', base)).toEqual(refused);
    // The same signature with s flipped to the upper half still verifies in WebCrypto: the host must refuse it.
    const [head, body, sig] = token.split('.') as [string, string, string];
    const bytes = Buffer.from(sig, 'base64url');
    const s = BigInt(`0x${bytes.subarray(32).toString('hex')}`);
    const high = Buffer.concat([bytes.subarray(0, 32), Buffer.from((N - s).toString(16).padStart(64, '0'), 'hex')]);
    expect(await readAdmission(`${head}.${body}.${high.toString('base64url')}`, base)).toEqual(refused);
  });
});

describe('asFounder', () => {
  const notAllowed = Object.assign(new Error('NotAllowed'), { error: 'NotAllowed' });
  const isNotAllowed = (e: unknown) => (e as { error?: string }).error === 'NotAllowed';

  test('a founder already: one attempt, no vouching', async () => {
    const calls: string[] = [];
    const out = await asFounder(async () => (calls.push('attempt'), 'made'), isNotAllowed, async () => void calls.push('vouch'));
    expect(out).toBe('made');
    expect(calls).toEqual(['attempt']);
  });

  test('not a founder: vouch once, then try once more', async () => {
    const calls: string[] = [];
    let founder = false;
    const out = await asFounder(
      async () => {
        calls.push('attempt');
        if (!founder) throw notAllowed;
        return 'made';
      },
      isNotAllowed,
      async () => {
        calls.push('vouch');
        founder = true;
      },
    );
    expect(out).toBe('made');
    expect(calls).toEqual(['attempt', 'vouch', 'attempt']);
  });

  test('still refused after vouching, any other refusal, or a site that cannot vouch: the refusal stands', async () => {
    const calls: string[] = [];
    const always = async () => {
      calls.push('attempt');
      throw notAllowed;
    };
    await expect(asFounder(always, isNotAllowed, async () => void calls.push('vouch'))).rejects.toBe(notAllowed);
    expect(calls).toEqual(['attempt', 'vouch', 'attempt']);
    const other = new Error('HandleTaken');
    await expect(asFounder(async () => Promise.reject(other), isNotAllowed, async () => void calls.push('vouch again'))).rejects.toBe(other);
    await expect(asFounder(always, isNotAllowed, null)).rejects.toBe(notAllowed);
    expect(calls).not.toContain('vouch again');
  });
});
