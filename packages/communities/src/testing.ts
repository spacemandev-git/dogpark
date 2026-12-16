/**
 * Fakes for the outside world (DNS, certificates, the group host) and a test database. The test
 * database applies only the social (0100-0199) and communities (0200-0299) migrations: this package
 * reads those tables and nothing of the account tables, which are being rebuilt separately.
 */

import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import type { CertificateInfo, Certificates, DnsResolver, ProvisioningHost } from './ports.ts';
import { DnsUnavailable } from './ports.ts';
import type { CommunityRecord } from './record.ts';
import type { Did } from './types.ts';

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../migrations');
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark';

export interface TestDb {
  sql: postgres.Sql;
  drop(): Promise<void>;
}

export async function createTestDb(label = 'communities'): Promise<TestDb> {
  const name = `dogpark_${label}_${randomBytes(5).toString('hex')}`;
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const sql = postgres(url.toString(), { max: 6, transform: postgres.camel, onnotice: () => {} });
  // Every migration, not only the social and community ones: later files may refer to accounts.
  const files = (await readdir(MIGRATIONS)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  for (const f of files) await sql.unsafe(await readFile(join(MIGRATIONS, f), 'utf8'));
  return {
    sql,
    async drop() {
      await sql.end({ timeout: 2 });
      const again = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
      try {
        await again.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await again.end();
      }
    }
  };
}

/** A clock tests move by hand. */
export function fakeClock(start = Date.UTC(2026, 11, 15, 12)) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms), set: (ms: number) => (t = ms) };
}

/** DNS from a table the test fills in. `down` makes every lookup fail as if the resolver timed out. */
export class FakeDns implements DnsResolver {
  txtRecords = new Map<string, string[]>();
  cnames = new Map<string, string>();
  addrs = new Map<string, string[]>();
  /** Names under which any label answers (`*.example.com` -> the same as example.com's wildcard). */
  wildcards = new Map<string, string>();
  down = false;

  async txt(name: string) {
    if (this.down) throw new DnsUnavailable('down');
    return this.txtRecords.get(name) ?? [];
  }
  async cname(name: string) {
    if (this.down) throw new DnsUnavailable('down');
    const parent = name.slice(name.indexOf('.') + 1);
    return this.cnames.get(name) ?? this.wildcards.get(parent) ?? null;
  }
  async addresses(name: string) {
    if (this.down) throw new DnsUnavailable('down');
    return this.addrs.get(name) ?? [];
  }
}

export class FakeCertificates implements Certificates {
  states = new Map<string, CertificateInfo>();
  /** What a new request answers. */
  onRequest: CertificateInfo = { state: 'issued' };
  removed: string[] = [];
  failRemove = false;
  async request(host: string) {
    const s = this.states.get(host) ?? this.onRequest;
    this.states.set(host, s);
    return s;
  }
  async check(host: string) {
    return this.states.get(host) ?? { state: 'none' as const };
  }
  async remove(host: string) {
    if (this.failRemove) throw new Error('The provider is down.');
    this.states.delete(host);
    this.removed.push(host);
  }
}

/**
 * A group host that keeps its groups in memory and can be told to fail at any call, including
 * after doing the work (the crash between "made it" and "answered").
 */
export class FakeGroupHost implements ProvisioningHost {
  groups = new Map<string, { did: Did; handle: string | null }>(); // by key
  records = new Map<Did, CommunityRecord | null>();
  created = 0;
  failNext: Partial<Record<'findGroup' | 'createGroup' | 'createGroupAfter' | 'setHandle' | 'putCommunityRecord', boolean>> = {};

  private fail(name: keyof FakeGroupHost['failNext']) {
    if (this.failNext[name]) {
      this.failNext[name] = false;
      throw new Error(`group host: ${name} failed`);
    }
  }
  async findGroup({ key }: { key: string }) {
    this.fail('findGroup');
    return this.groups.get(key)?.did ?? null;
  }
  async createGroup(input: { key: string }) {
    this.fail('createGroup');
    const did = `did:plc:group${++this.created}${randomBytes(4).toString("hex")}`;
    this.groups.set(input.key, { did, handle: null });
    this.fail('createGroupAfter');
    return did;
  }
  async setHandle(groupDid: Did, handle: string) {
    this.fail('setHandle');
    for (const g of this.groups.values()) if (g.did === groupDid) g.handle = handle;
  }
  async putCommunityRecord(groupDid: Did, record: CommunityRecord | null) {
    this.fail('putCommunityRecord');
    this.records.set(groupDid, record);
  }
}
