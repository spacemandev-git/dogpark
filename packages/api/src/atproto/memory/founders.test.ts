/**
 * Starting a group on a closed host, through the API, against the in-memory host: a member the
 * host has not admitted is vouched for by the site once, and then starts groups as any founder.
 */

import { describe, expect, test } from 'bun:test';
import { NSID } from '@dogpark/shared';
import { loadConfig } from '../../config.ts';
import { createMemoryLogger } from '../../logger.ts';
import { createSecrets } from '../../secrets.ts';
import { createHarness } from '../../testing/harness.ts';
import { createMemoryIndex } from '../../testing/memory-index.ts';
import { createMemoryGateway } from './index.ts';

async function siteKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
}

const newGroup = (address: string) => ({ name: `Group ${address}`, address, visibility: 'public', joinPolicy: 'open', listed: true });
const settings = { $type: NSID.settings, visibility: 'public' as const, listed: true, updatedAt: '2026-01-01T00:00:00Z' };

describe('a closed group host that believes the site', () => {
  test('POST /api/groups: not a founder, so the site vouches once; the second group needs nothing', async () => {
    const h = await createHarness({ env: { SITE_DID_PRIVATE_JWK: await siteKey() } });
    expect(h.gateway.closedHost).toBe(true);
    const ann = await h.user('ann');
    expect(h.gateway.founders.has(ann.did)).toBe(false);

    const first = await h.request('POST', '/api/groups', { token: ann.token, body: newGroup('anns-first') });
    expect(first.status).toBe(200);
    expect(first.body.group.handle).toBe('anns-first.groups.dogpark.space');
    expect(h.gateway.founders.get(ann.did)).toBe('did:web:localhost%3A8787');
    expect(h.gateway.redeemed).toEqual([ann.did]);

    const second = await h.request('POST', '/api/groups', { token: ann.token, body: newGroup('anns-second') });
    expect(second.status).toBe(200);
    expect(h.gateway.redeemed).toEqual([ann.did]);
  });

  test('each member is vouched for themself, never for someone else', async () => {
    const h = await createHarness({ env: { SITE_DID_PRIVATE_JWK: await siteKey() } });
    const ann = await h.user('ann');
    const bob = await h.user('bob');
    expect((await h.request('POST', '/api/groups', { token: ann.token, body: newGroup('anns') })).status).toBe(200);
    expect(h.gateway.founders.has(bob.did)).toBe(false);
    expect((await h.request('POST', '/api/groups', { token: bob.token, body: newGroup('bobs') })).status).toBe(200);
    expect(h.gateway.redeemed).toEqual([ann.did, bob.did]);
  });

  test('an operator, or someone admitted before, is never vouched for', async () => {
    const h = await createHarness({ env: { SITE_DID_PRIVATE_JWK: await siteKey() } });
    const ann = await h.user('ann');
    h.gateway.addFounder(ann.did);
    expect((await h.request('POST', '/api/groups', { token: ann.token, body: newGroup('anns') })).status).toBe(200);
    expect(h.gateway.redeemed).toEqual([]);
  });
});

describe('without the site key', () => {
  test('a closed host refuses a member it has not admitted, and nothing is vouched', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1' });
    const deps = { config, index: createMemoryIndex(), secrets: createSecrets(config.appSecret), log: createMemoryLogger(), now: () => 1_000 };
    const gateway = createMemoryGateway(deps, { closedHost: true });
    const ann = gateway.account('ann.test').did;
    const input = { actor: ann, name: 'G', address: 'gee', description: '', joinPolicy: 'open' as const, isPublic: true, settings };
    await expect(gateway.createGroup(input)).rejects.toMatchObject({ code: 'Forbidden' });
    expect(gateway.redeemed).toEqual([]);
    gateway.addFounder(ann);
    expect((await gateway.createGroup(input)).did).toStartWith('did:plc:');
  });

  test('the host stays open, as DEV_AUTH has always had it', async () => {
    const h = await createHarness();
    expect(h.gateway.closedHost).toBe(false);
    const ann = await h.user('ann');
    expect((await h.request('POST', '/api/groups', { token: ann.token, body: newGroup('anns') })).status).toBe(200);
    expect(h.gateway.founders.size).toBe(0);
  });
});
