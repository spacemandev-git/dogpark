/**
 * A community's home group made through the gateway by the real provisioner, on a real Postgres:
 * the group gets the community's host as its handle, its public record when listed, a row in the
 * social index at once, and a crash after the group host made it never leads to a second group.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { COMMUNITY_NSID, createCommunities, createProvisioner, type CommunityService, type ProvisioningHost } from '@dogpark/communities';
import { createTestDb, type TestDb } from '@dogpark/communities/testing';
import { BUILTIN_ROLES, SELF } from '@dogpark/shared';
import { loadConfig } from '../config.ts';
import { createMemoryLogger } from '../logger.ts';
import { createSecrets } from '../secrets.ts';
import { createMemoryIndex } from '../testing/memory-index.ts';
import { createHomeGroupHost, homeGroupAddress } from './home-groups.ts';
import { createMemoryGateway, type MemoryGateway } from './memory/index.ts';

let t: TestDb;
let service: CommunityService;
let gateway: MemoryGateway;
let index: ReturnType<typeof createMemoryIndex>;
let made = 0;
/** Groups the service account was never let into: what a crash inside the gateway's `createGroup` leaves. */
const halfMade = new Set<string>();
let host: ProvisioningHost;

beforeAll(async () => {
  t = await createTestDb('home_groups');
  service = await createCommunities({ db: t.sql, platformHost: 'dogpark.test', platformOrigin: 'https://dogpark.test' });
  const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: 'https://dogpark.test' });
  const now = () => Date.now();
  index = createMemoryIndex({ now });
  const log = createMemoryLogger();
  gateway = createMemoryGateway({ config, index, secrets: createSecrets(config.appSecret, now), log, now });
  const counting = {
    ...gateway,
    createGroup: (input: Parameters<MemoryGateway['createGroup']>[0]) => (made++, gateway.createGroup(input)),
    readGroup: async (did: string) => (halfMade.has(did) ? null : gateway.readGroup(did)),
  };
  host = createHomeGroupHost({ gateway: counting, index, now, log, handleOf: async (did) => gateway.handleOf(did) });
});
afterAll(() => t.drop());

let n = 0;
async function community(listed: boolean) {
  const maker = gateway.account(`maker${++n}.pack.dogpark.test`);
  const { community } = await service.create({ slug: `home-${n}`, name: `Home ${n}`, accent: '#ffc6ff', listed, createdBy: maker.did });
  return { id: community.id, maker: maker.did, slug: community.slug };
}

test('a community gets its home group, named by its host, in the index at once, with its record', async () => {
  const c = await community(true);
  const provisioner = createProvisioner(service, { host, serviceDid: 'did:web:dogpark.test' });
  expect(await provisioner.advance(c.id)).toEqual({ state: 'active' });
  const home = service.byId(c.id)!.homeGroupDid!;
  expect(home).toStartWith('did:');
  const row = index.getGroup(home);
  expect(row?.handle).toBe(`${c.slug}.dogpark.test`);
  // The maker runs it; the service account reads it through the bot role.
  const roles = (did: string) => JSON.parse(index.listMembers(home).find((m) => m.memberDid === did)?.roles ?? '[]') as string[];
  expect(roles(c.maker)).toContain(BUILTIN_ROLES.admin);
  expect(roles(gateway.serviceDid)).toContain(BUILTIN_ROLES.app);
  expect(gateway.groupRecordOf(home, COMMUNITY_NSID, SELF)).toMatchObject({ name: `Home ${n}`, appUrl: `https://${c.slug}.dogpark.test` });
  // Its address stays its own after it takes the community's host as its handle.
  expect((await gateway.checkGroupAddress(homeGroupAddress(service.core.row(c.id)!.provisionKey))).available).toBe(false);
});

test('a crash after the group host made the group, before it was stored, does not make a second', async () => {
  const c = await community(false);
  let crashed = false;
  const crashing: ProvisioningHost = {
    ...host,
    async createGroup(input) {
      await host.createGroup(input);
      crashed = true;
      throw new Error('the process died here');
    }
  };
  const before = made;
  expect((await createProvisioner(service, { host: crashing, serviceDid: 'did:web:dogpark.test' }).advance(c.id)).state).toBe('failed');
  expect(crashed).toBe(true);
  expect(service.byId(c.id)!.homeGroupDid).toBeNull();
  // The next try (a sweep, after a restart) finds the group under the community's key.
  expect(await createProvisioner(service, { host, serviceDid: 'did:web:dogpark.test' }).advance(c.id)).toEqual({ state: 'active' });
  expect(made - before).toBe(1);
  const home = service.byId(c.id)!.homeGroupDid!;
  expect(index.getGroup(home)?.handle).toBe(`${c.slug}.dogpark.test`);
  // Unlisted: no public record.
  expect(gateway.groupRecordOf(home, COMMUNITY_NSID, SELF)).toBeUndefined();
});

test('a crash while the group was being made: the half-made one goes, and the community gets another', async () => {
  const c = await community(false);
  let first = '';
  const crashing: ProvisioningHost = {
    ...host,
    async createGroup(input) {
      first = await host.createGroup(input);
      halfMade.add(first);
      throw new Error('the process died here');
    }
  };
  expect((await createProvisioner(service, { host: crashing, serviceDid: 'did:web:dogpark.test' }).advance(c.id)).state).toBe('failed');
  expect(await createProvisioner(service, { host, serviceDid: 'did:web:dogpark.test' }).advance(c.id)).toEqual({ state: 'active' });
  const home = service.byId(c.id)!.homeGroupDid!;
  expect(home).not.toBe(first);
  expect(service.groupsOf(c.id)).toEqual([home]);
  expect(index.getGroup(home)?.handle).toBe(`${c.slug}.dogpark.test`);
  expect(await gateway.readGroup(first)).toBeNull();
});
