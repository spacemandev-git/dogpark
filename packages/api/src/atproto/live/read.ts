/**
 * Reading groups and spaces as the Dog Park service account: every writer's records in a space
 * (with a sync credential the group host gives a member who may read it), and a group's whole
 * state from `getGroup` plus its members space. Everything read here is untrusted; shapes are
 * checked before they reach a `GroupState`.
 */

import { l } from '@atproto/lex';
import {
  buildSpaceCredentialProvider,
  delegationTokenProviderFor,
  SpaceCredentialProviderCache,
  SpaceReader,
  type NotifyRegistrationProvider,
  type SpaceCredentialProvider,
} from '@atproto/lex-space';
import { createDidResolver } from '@atproto/oauth-client';
import { BUILTIN_ROLES, isDid, JOIN_POLICIES, NSID, SELF, spaceUri, type JoinPolicy, type SpaceRef } from '@dogpark/shared';
import type { GroupMemberState, GroupRoleState, GroupState, SpaceRecord } from '../gateway.ts';
import type { ActorAgent } from './agents.ts';
import type { GroupHost } from './host.ts';
import { isPublicRead, readRolesOf } from './policies.ts';
import { isXrpcError } from './xrpc.ts';

type SpaceRefString = Parameters<typeof SpaceReader.openSpace>[1];
type DidResolver = NonNullable<Parameters<typeof buildSpaceCredentialProvider>[0]['didResolver']>;

/** One `l.space` schema per space type: records are read raw and validated by the API itself. */
const schemas = new Map<string, ReturnType<typeof l.space>>();
function schemaFor(ref: SpaceRef) {
  const key = `${ref.type} ${ref.skey === SELF ? 'self' : 'any'}`;
  let schema = schemas.get(key);
  if (!schema) {
    // The key kind only checks `skey`; the collections list is empty because nothing is validated here.
    schema = ref.skey === SELF ? l.space('literal:self', ref.type as `${string}.${string}.${string}`, []) : l.space('any', ref.type as `${string}.${string}.${string}`, []);
    schemas.set(key, schema);
  }
  return schema;
}

/** The most the group host lists of a writer log at once. */
const WRITERS_PAGE = 1000;

export interface SpaceReading {
  /** Every record in the space, across writers. */
  records(space: SpaceRef): AsyncIterable<SpaceRecord>;
  /** The space's revision after `since`; see `Gateway.spaceRevision`. */
  revision(space: SpaceRef, since: string | null): Promise<string | null>;
  /** Asks for a fresh credential that registers `notify` with the space's authority. */
  watch(space: SpaceRef, notify: NotifyRegistrationProvider): Promise<void>;
}

/** `outward` is the `fetch` for every member's PDS, which their DID document names: see `guardedFetch`. */
export function createSpaceReading(service: ActorAgent, plcUrl: string, allowHttp: boolean, outward: typeof fetch): SpaceReading {
  const didResolver = createDidResolver({ plcDirectoryUrl: plcUrl, allowHttp, fetch: outward }) as unknown as DidResolver;
  const delegationTokenProvider = delegationTokenProviderFor(service as Parameters<typeof delegationTokenProviderFor>[0]);
  // One credential per space, reused until it nears its end, so a sweep does not ask anew each read.
  const credentials: SpaceCredentialProvider = SpaceCredentialProviderCache.for(
    buildSpaceCredentialProvider({ delegationTokenProvider, didResolver, fetch: outward }),
  ).getCredential;

  return {
    async *records(space) {
      // The reader resolves the authority's DID itself too; without our resolver it would ask plc.directory.
      const reader = SpaceReader.openSpace(schemaFor(space), spaceUri(space) as SpaceRefString, { credentialProvider: credentials, didResolver, fetch: outward });
      try {
        for await (const item of reader.allRecords({ concurrency: 4 })) {
          const ref = { ...space, repo: item.repo, collection: item.collection, rkey: item.rkey };
          yield {
            ref,
            uri: `${spaceUri(space)}/${item.repo}/${item.collection}/${item.rkey}`,
            cid: item.cid.toString(),
            value: item.record,
          };
        }
      } catch (e) {
        // A space never made, or deleted, holds no records.
        if (isXrpcError(e, 'SpaceNotFound', 'SpaceDeleted')) return;
        throw e;
      }
    },
    async revision(space, since) {
      const reader = SpaceReader.openSpace(schemaFor(space), spaceUri(space) as SpaceRefString, { credentialProvider: credentials, didResolver, fetch: outward });
      // The writer log is in space-revision order, so the last entry listed is the newest; with
      // `since`, an unchanged space lists nothing.
      let cursor = since ?? undefined;
      let rev = since ?? '';
      try {
        for (let page = 0; page < 1000; page++) {
          const { body } = await reader.listWriters({ cursor, limit: WRITERS_PAGE });
          const last = body.repos.at(-1) as { spaceRev?: unknown } | undefined;
          if (!last || typeof last.spaceRev !== 'string') return rev;
          rev = last.spaceRev;
          if (body.repos.length < WRITERS_PAGE || !body.cursor || body.cursor === cursor) return rev;
          cursor = body.cursor;
        }
        return rev;
      } catch (e) {
        if (isXrpcError(e, 'SpaceNotFound', 'SpaceDeleted')) return null;
        throw e;
      }
    },
    async watch(space, notify) {
      const reader = SpaceReader.openSpace(schemaFor(space), spaceUri(space) as SpaceRefString, {
        delegationTokenProvider,
        didResolver,
        notifyRegistrationProvider: notify,
        fetch: outward,
      });
      await reader.authorize({ renew: true });
    },
  };
}

// ----- Group state -------------------------------------------------------------------------------

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function parseTime(v: unknown): number {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function joinPolicyOf(v: unknown): JoinPolicy {
  return (JOIN_POLICIES as readonly string[]).includes(v as string) ? (v as JoinPolicy) : 'approval';
}

export interface GroupView {
  state: GroupState;
  /** Each space's current `org.atgrp.policy`, by space URI. */
  policies: Map<string, unknown>;
}

/**
 * A group's state as the service account sees it. Null when the host does not know the group or
 * it has no `space.dogpark.board` space (another app's group the service account was added to).
 */
export async function readGroupView(
  host: GroupHost,
  service: ActorAgent,
  reading: SpaceReading,
  groupDid: string,
  /** False while a group is being set up, before its board exists. */
  requireBoard = true,
): Promise<GroupView | null> {
  const view = await host.query(service, 'org.atgrp.internal.getGroup', { group: groupDid });
  const group = obj(view.group);
  if (str(group.did) !== groupDid) return null;

  const spaces = Array.isArray(view.spaces) ? view.spaces.map(obj) : [];
  const board = spaces.find((s) => str(s.uri) === spaceUri({ authority: groupDid, type: NSID.boardSpace, skey: SELF }));
  if (!board && requireBoard) return null;

  const channels: GroupState['channels'] = [];
  const channelPrefix = `at:space/${groupDid}/${NSID.channelSpace}/`;
  for (const s of spaces) {
    const uri = str(s.uri);
    if (!uri.startsWith(channelPrefix)) continue;
    const skey = uri.slice(channelPrefix.length);
    if (!skey || skey.includes('/')) continue;
    channels.push({ space: { authority: groupDid, type: NSID.channelSpace, skey }, readRoles: readRolesOf(s.policy) });
  }

  // Roles and memberships: the records in the members space are the whole truth (permissions,
  // join times, confirmations); `getGroup` names roles but not every field.
  const roles = new Map<string, GroupRoleState>();
  const memberships = new Map<string, { roles: string[]; joinedAt: number }>();
  const confirmed = new Set<string>();
  for await (const rec of reading.records({ authority: groupDid, type: NSID.atgrpMembers, skey: SELF })) {
    const value = obj(rec.value);
    if (rec.ref.repo === groupDid && rec.ref.collection === NSID.atgrpRole) {
      roles.set(rec.ref.rkey, {
        roleId: rec.ref.rkey,
        displayName: str(value.displayName, rec.ref.rkey).slice(0, 640),
        description: str(value.description).slice(0, 20_000),
        permissions: strings(value.permissions).slice(0, 100),
        canAssign: strings(value.canAssign).slice(0, 100),
        isDefault: value.default === true,
        isBot: value.bot === true,
      });
    } else if (rec.ref.repo === groupDid && rec.ref.collection === NSID.atgrpMembership && isDid(rec.ref.rkey)) {
      memberships.set(rec.ref.rkey, { roles: strings(value.roles).slice(0, 100), joinedAt: parseTime(value.createdAt) });
    } else if (rec.ref.collection === NSID.atgrpConfirmation && rec.ref.rkey === SELF) {
      confirmed.add(rec.ref.repo);
    }
  }
  // The host's built-in roles may have no record of their own; `getGroup` still names them.
  for (const r of Array.isArray(view.roles) ? view.roles.map(obj) : []) {
    const key = str(r.key);
    if (!key || roles.has(key)) continue;
    const binding = (Array.isArray(view.bindings) ? view.bindings.map(obj) : []).find((b) => str(b.role) === key);
    roles.set(key, {
      roleId: key,
      displayName: str(r.name, key),
      description: str(r.description),
      permissions: (Array.isArray(binding?.permissions) ? binding.permissions.map(obj) : []).map((p) => str(p.scope)).filter(Boolean),
      canAssign: (Array.isArray(binding?.canAssign) ? binding.canAssign.map(obj) : []).map((c) => str(c.role)).filter(Boolean),
      isDefault: r.default === true,
      isBot: r.bot === true,
    });
  }

  const members: GroupMemberState[] = [...memberships.entries()].map(([did, m]) => {
    const memberRoles = m.roles.includes(BUILTIN_ROLES.member) ? m.roles : [BUILTIN_ROLES.member, ...m.roles];
    return { did, roles: memberRoles, joinedAt: m.joinedAt, confirmed: confirmed.has(did) };
  });

  const policies = new Map<string, unknown>(spaces.map((s) => [str(s.uri), s.policy]));
  const state: GroupState = {
    did: groupDid,
    handle: str(group.handle, str(group.address)),
    displayName: str(group.displayName).slice(0, 640),
    description: str(group.description).slice(0, 20_000),
    avatarUrl: str(group.avatar),
    joinPolicy: joinPolicyOf(group.joinPolicy),
    boardPublic: isPublicRead(board?.policy),
    roles: [...roles.values()],
    members,
    channels,
  };
  return { state, policies };
}
