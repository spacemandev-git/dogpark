/**
 * The live gateway: the API talking to real atproto servers. People's own records go to their PDS
 * through the OAuth session the site keeps for them (`PersonSessions`); group-authored writes go
 * to the group host with a group token issued for the acting member, so the host enforces their
 * roles; reads for the index are made by the Dog Park service account, a member of every Onion
 * DAO group through the `dogpark-app` role.
 *
 * Which `fetch` each call goes through:
 * - a person's PDS: the site's OAuth client (`sessions.restore`), whose fetch refuses any host
 *   that is not on the public internet (the site's `safe-fetch.ts`);
 * - every member's PDS while reading a space, DID documents and handles: `outward` (`guardedFetch`,
 *   the same guard), each call bounded in time and size (see `createLiveGateway`);
 * - Dog Park's own PDS (the service account), the group host and the PLC directory, as configured.
 */

import { createHash } from 'node:crypto';
import { createDidResolver } from '@atproto/oauth-client';
import type { NotifyRegistrationProvider } from '@atproto/lex-space';
import {
  BUILTIN_ROLES,
  BOT_ROLE_PERMISSIONS,
  isDid,
  isGroupAddress,
  isHandle,
  isRecordKey,
  normalizeHandle,
  NSID,
  parseRecordUri,
  SELF,
  spaceUri,
  type ReportReason,
  type SpaceRef,
} from '@dogpark/shared';
import type { GatewayDeps } from '../../context.ts';
import { CONSENT_MESSAGE } from '../../auth/middleware.ts';
import { guardedFetch } from '../../embed/ssrf.ts';
import { localNetworkGuard } from '../../federation/local-network.ts';
import { ApiError, forbidden, invalid, notFound } from '../../errors.ts';
import { ADMISSION_LXM, asFounder, parseSiteKey, signAdmission, siteDidFor } from '../admission.ts';
import type { Gateway, GroupState, ModQueueItem, SpaceRecord, WrittenRecord } from '../gateway.ts';
import type { PersonSessions } from '../people.ts';
import { passwordAgent, type ActorAgent } from './agents.ts';
import { createGroupHosts } from './group-hosts.ts';
import { GroupHost, type GroupWriter } from './host.ts';
import { boardPolicy, channelPolicy, eventsPolicy, readRolesOf, samePolicy, type RolePermissions, type SpacePolicy } from './policies.ts';
import { createSpaceReading, readGroupView, REPO_MAX_BYTES, type GroupView } from './read.ts';
import { asXrpcError, isXrpcError, originHandler, toApiError, XRPC_MAX_BYTES, XRPC_TIMEOUT_MS, xrpcProcedure, xrpcQuery } from './xrpc.ts';

export interface LiveGatewayOptions {
  /** The OAuth sessions the site keeps for its members: how the gateway acts as a person. */
  sessions: PersonSessions;
  /**
   * Where the group host sends `notifySpaceUpdate` (it calls the origin; the path is ignored).
   * Defaults to `config.atproto.notifyUrl`.
   */
  notifyEndpoint?: string;
  /** The service account's session, when the caller already made one (the e2e script does). */
  serviceAgent?: ActorAgent;
  /**
   * The `fetch` for servers a handle or DID document names, in place of the default (which calls
   * the configured servers as they are and guards the rest). The e2e script passes one that
   * guards every call, so the guarded path is run against real servers and not only in production.
   */
  outward?: typeof fetch;
}

const REASONS: Record<ReportReason, string> = {
  spam: 'org.atgrp.mod.defs#reasonSpam',
  violation: 'org.atgrp.mod.defs#reasonViolation',
  misleading: 'org.atgrp.mod.defs#reasonMisleading',
  nsfw: 'org.atgrp.mod.defs#reasonNsfw',
  rude: 'org.atgrp.mod.defs#reasonRude',
  other: 'org.atgrp.mod.defs#reasonOther',
};

const SERVICE_JOIN_MESSAGE = 'Keeps this group in sync with the app.';

/** The record key of the group's takedown label on `uri`: one label per subject, found again by key. */
export function takedownKey(uri: string): string {
  const digest = createHash('sha256').update(uri).digest();
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  for (let i = 0; i < 26; i++) out += alphabet[digest[i]! % 32];
  return `td-${out}`;
}

const nowIso = (now: () => number) => new Date(now()).toISOString();

export async function createLiveGateway(base: GatewayDeps, options: LiveGatewayOptions): Promise<Gateway> {
  const { config, log, now, secrets } = base;
  const a = config.atproto;
  const allowHttp = config.env !== 'production' && a.plcUrl.startsWith('http:');
  // Our own servers are called as configured, wherever they are. Every other server is one that a
  // handle or a DID document named, and is refused unless it is on the public internet.
  // Each is bounded in time and size (`guardedFetch`): DID documents and handles by its defaults,
  // the group hosts as `xrpc.ts` reads them, and a member's whole repo in a space by `REPO_MAX_BYTES`.
  const ours = new Set([a.pdsUrl, a.groupHostUrl, a.plcUrl].map((url) => new URL(url).host));
  const guardOf = localNetworkGuard(config.env !== 'production');
  const outward = options.outward ?? guardedFetch(ours, guardOf);
  const toHosts = options.outward ?? guardedFetch(ours, guardOf, { timeoutMs: XRPC_TIMEOUT_MS, maxBytes: XRPC_MAX_BYTES });
  const toRepos = options.outward ?? guardedFetch(ours, guardOf, { timeoutMs: XRPC_TIMEOUT_MS, maxBytes: REPO_MAX_BYTES });
  const host = new GroupHost(a.groupHostUrl, a.groupHostDid, now);
  const service = options.serviceAgent ?? (await passwordAgent(a.pdsUrl, a.serviceHandle, a.servicePassword));
  const reading = createSpaceReading(service, a.plcUrl, allowHttp, toRepos, log);
  const didResolver = createDidResolver({ plcDirectoryUrl: a.plcUrl, allowHttp, fetch: outward });
  // Groups of other deployments may live on other hosts; ours are found in the index, unasked.
  const groupHosts = createGroupHosts({
    own: host,
    isOwn: (groupDid) => base.index.getGroup(groupDid) !== undefined,
    resolveDid: (did) => didResolver.resolve(did as Parameters<typeof didResolver.resolve>[0]),
    fetch: toHosts,
    now,
  });
  const hostOf = (groupDid: string) => groupHosts.hostOf(groupDid);
  const pds = originHandler(a.pdsUrl);
  const notifyEndpoint = options.notifyEndpoint ?? config.atproto.notifyUrl;
  // The site's word for its members on the closed host, when it has a key to give it with.
  const site = a.sitePrivateJwk ? { did: siteDidFor(config.publicUrl), key: parseSiteKey(a.sitePrivateJwk) } : null;

  /** Runs a remote operation, turning any failure into an `ApiError` that says what failed. */
  const guard = async <T>(doing: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      const err = toApiError(e, doing);
      if (err.code === 'UpstreamFailure') log.warn('atproto call failed', { doing, error: String((e as Error)?.message ?? e) });
      throw err;
    }
  };

  /**
   * The person's session as an agent. Without one the site must ask them to sign in once more:
   * their site session is fine, it is the grant at their PDS that is missing.
   */
  const agentFor = async (actor: string): Promise<ActorAgent> => {
    if (!isDid(actor)) throw invalid('That account is not valid.');
    const session = await options.sessions.restore(actor);
    if (!session) {
      log.info('no oauth session for a member', { did: actor });
      throw new ApiError('SocialConsentNeeded', CONSENT_MESSAGE);
    }
    return session;
  };

  const groupWriter = async (actor: string, groupDid: string, space: SpaceRef | string, fresh = false): Promise<GroupWriter> =>
    host.asGroup(await agentFor(actor), groupDid, typeof space === 'string' ? space : spaceUri(space), fresh);

  const boardOf = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.boardSpace, skey: SELF });
  const eventsOf = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.eventsSpace, skey: SELF });
  const membersOf = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.atgrpMembers, skey: SELF });
  const metaOf = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.atgrpMeta, skey: SELF });

  const written = (out: Record<string, unknown>): WrittenRecord => ({
    uri: typeof out.uri === 'string' ? out.uri : '',
    cid: typeof out.cid === 'string' ? out.cid : '',
  });

  const view = async (groupDid: string, requireBoard = true): Promise<GroupView> => {
    const v = await readGroupView(host, service, reading, groupDid, requireBoard);
    if (!v) throw notFound('That group');
    return v;
  };

  const rolePermissions = (state: GroupState, without?: string): RolePermissions[] =>
    state.roles.filter((r) => r.roleId !== without).map((r) => ({ roleId: r.roleId, permissions: r.permissions }));

  /**
   * Rewrites each `space.dogpark.*` space's policy that no longer matches the group's roles (see
   * `policies.ts` for why grants follow roles). `without` leaves out a role about to be deleted.
   */
  const syncPolicies = async (actor: string, groupDid: string, opts: { without?: string; isPublic?: boolean } = {}) => {
    const { state, policies } = await view(groupDid);
    const roles = rolePermissions(state, opts.without);
    const isPublic = opts.isPublic ?? state.boardPublic;
    const wanted: [SpaceRef, SpacePolicy][] = [
      [boardOf(groupDid), boardPolicy(roles, isPublic)],
      [eventsOf(groupDid), eventsPolicy(roles, isPublic)],
      ...state.channels.map(({ space, readRoles }): [SpaceRef, SpacePolicy] => {
        const kept = readRoles.filter((r) => r !== opts.without);
        return [space, channelPolicy(roles, readRoles.length > 0 && kept.length === 0 ? [BUILTIN_ROLES.admin] : kept)];
      }),
    ];
    for (const [space, policy] of wanted) {
      const uri = spaceUri(space);
      if (!policies.has(uri) || samePolicy(policies.get(uri), policy)) continue;
      const writer = await groupWriter(actor, groupDid, space, true);
      await writer.call('com.atproto.space.updateSpace', { policy });
    }
  };

  /** The person's confirmation of their membership, in their own repo in the members space. */
  const confirm = async (agent: ActorAgent, groupDid: string) => {
    await xrpcProcedure(agent.fetchHandler, 'com.atproto.space.putRecord', {
      space: spaceUri(membersOf(groupDid)),
      repo: agent.did,
      collection: NSID.atgrpConfirmation,
      rkey: SELF,
      record: { $type: NSID.atgrpConfirmation, createdAt: nowIso(now) },
    });
  };

  /** Everyone whose request to join is waiting, as the group host has it. `agent` needs the power to admit. */
  const waitingToJoin = async (agent: ActorAgent, groupDid: string) => {
    const out: { memberDid: string; message: string; createdAt: number }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await host.query(agent, 'org.atgrp.listJoinRequests', { group: groupDid, limit: 100, cursor });
      for (const r of Array.isArray(res.requests) ? res.requests : []) {
        const { member, message, createdAt } = (r ?? {}) as Record<string, unknown>;
        if (typeof member !== 'string' || !isDid(member)) continue;
        const at = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN;
        out.push({ memberDid: member, message: typeof message === 'string' ? message : '', createdAt: Number.isFinite(at) ? at : 0 });
      }
      cursor = typeof res.cursor === 'string' && res.cursor ? res.cursor : undefined;
      if (!cursor) break;
    }
    return out;
  };

  /**
   * Makes the member a founder on the site's word (`infra/groups/README.md`, "How the site vouches
   * for its members"): an admission signed now for the session's own DID, redeemed through their
   * PDS, which signs the call as them, so the host sees the member as the caller and compares it to
   * `sub`. Nobody else can be named: `sub` is the session's DID, and the session is the actor's.
   */
  const vouchFor = (agent: ActorAgent) => async () => {
    if (!site) return;
    const token = await signAdmission({ key: site.key, iss: site.did, aud: a.groupHostDid, sub: agent.did, now: now() });
    try {
      const out = await host.procedure(agent, ADMISSION_LXM, { token });
      log.info('member admitted as a founder', { did: agent.did, issuer: typeof out.issuer === 'string' ? out.issuer : '' });
    } catch (e) {
      // The token is never logged; the host's error name says which check failed.
      log.warn('the group host refused the site’s admission', { did: agent.did, error: asXrpcError(e)?.error ?? String((e as Error)?.message ?? e) });
      if (isXrpcError(e, 'InvalidAdmission', 'AdmissionForAnother')) {
        throw new ApiError('Forbidden', 'The group host did not accept this app’s word for your account just now. Try again, and tell the community’s admins if it keeps happening.', { cause: e });
      }
      throw e;
    }
  };

  /** Their inbox, where groups write invites. Best effort: an invite still reaches them through the host's list. */
  const ensureInbox = async (agent: ActorAgent) => {
    try {
      await xrpcProcedure(agent.fetchHandler, 'com.atproto.space.createSpace', {
        spaceType: NSID.atgrpInbox,
        skey: SELF,
        policy: { $type: 'com.atproto.memberspace.policy', publicWrite: true },
      });
    } catch (e) {
      if (!isXrpcError(e, 'SpaceAlreadyExists')) log.info('inbox not made', { did: agent.did, error: (e as Error)?.message });
    }
  };

  // The host presents this token on `confirmRegistration` and `notifySpaceUpdate`; `src/sync`
  // checks it with the same purpose, so only a registration we made is honoured.
  const notifyProvider: NotifyRegistrationProvider = async (space) => ({
    endpoint: notifyEndpoint as `${string}:${string}`,
    token: secrets.sign('space-notify', space.toString()),
  });

  const resolveHandle = async (handle: string): Promise<string | null> => {
    const normalized = normalizeHandle(handle);
    if (!isHandle(normalized)) return null;
    try {
      const out = await xrpcQuery(pds, 'com.atproto.identity.resolveHandle', { handle: normalized });
      return typeof out.did === 'string' && isDid(out.did) ? out.did : null;
    } catch {
      return null;
    }
  };

  const handleOf = async (did: string): Promise<string | null> => {
    if (!isDid(did)) return null;
    try {
      const doc = await didResolver.resolve(did as Parameters<typeof didResolver.resolve>[0]);
      const aka = (doc.alsoKnownAs ?? []).find((u) => u.startsWith('at://'));
      if (!aka) return null;
      const handle = normalizeHandle(aka.slice('at://'.length));
      return (await resolveHandle(handle)) === did ? handle : null;
    } catch {
      return null;
    }
  };

  const gateway: Gateway = {
    // ----- People ------------------------------------------------------------------------------

    async welcome({ did }) {
      // Made in the background: an invitation is the only thing that needs it, and the first
      // request of someone's visit should not wait on their PDS.
      void agentFor(did)
        .then(ensureInbox)
        .catch((e: unknown) => log.info('inbox not made', { did, error: (e as Error)?.message }));
    },

    resolveHandle,
    handleOf,

    async serviceAuth({ actor, aud, lxm }) {
      return guard('ask your server to vouch for you', async () => {
        const out = await xrpcQuery((await agentFor(actor)).fetchHandler, 'com.atproto.server.getServiceAuth', {
          aud,
          lxm,
          exp: Math.floor(now() / 1000) + 60,
        });
        if (typeof out.token !== 'string') throw new ApiError('UpstreamFailure', 'Your server did not vouch for you just now. Try again.');
        return out.token;
      });
    },

    deploymentOf: (groupDid) => groupHosts.deploymentOf(groupDid),

    // ----- A person's own records --------------------------------------------------------------

    async putProfile(actor, record) {
      return guard('save your profile', async () => {
        const agent = await agentFor(actor);
        const out = await xrpcProcedure(agent.fetchHandler, 'com.atproto.repo.putRecord', {
          repo: actor,
          collection: NSID.profile,
          rkey: SELF,
          record: { ...record, $type: NSID.profile },
        });
        return written(out);
      });
    },

    async deleteProfile(actor) {
      await guard('remove your profile record', async () => {
        const agent = await agentFor(actor);
        // The PDS answers a delete of a record that is not there with success and no commit.
        await xrpcProcedure(agent.fetchHandler, 'com.atproto.repo.deleteRecord', { repo: actor, collection: NSID.profile, rkey: SELF });
      });
    },

    async putRecord({ actor, space, collection, rkey, record }) {
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      return guard('save that', async () => {
        const agent = await agentFor(actor);
        const out = await xrpcProcedure(agent.fetchHandler, 'com.atproto.space.putRecord', {
          space: spaceUri(space),
          repo: actor,
          collection,
          rkey,
          record: { ...record, $type: collection },
        });
        return written(out);
      });
    },

    async deleteRecord({ actor, ref }) {
      if (ref.repo !== actor) throw forbidden('You can only delete your own posts.');
      return guard('delete that', async () => {
        const agent = await agentFor(actor);
        await xrpcProcedure(agent.fetchHandler, 'com.atproto.space.deleteRecord', {
          space: spaceUri(ref),
          repo: actor,
          collection: ref.collection,
          rkey: ref.rkey,
        });
      });
    },

    // ----- Groups ------------------------------------------------------------------------------

    async checkGroupAddress(address) {
      if (!isGroupAddress(address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes.');
      const handle = `${address}${a.groupHandleDomain}`;
      return guard('check that address', async () => {
        const out = await host.publicQuery('org.atgrp.internal.checkAddress', { address: handle });
        return { available: out.available === true, handle };
      });
    },

    async createGroup(input) {
      if (!isGroupAddress(input.address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes.');
      const handle = `${input.address}${a.groupHandleDomain}`;
      return guard('start the group', async () => {
        const agent = await agentFor(input.actor);
        if (agent.did !== input.actor) throw new ApiError('UpstreamFailure', 'Your sign-in belongs to another account. Sign in again.');
        // Made under `approval` whatever was asked, so the service account's request waits and the
        // founder admits it with the `dogpark-app` role; the asked-for policy is set at the end.
        // The host is closed: a member it has not admitted yet is refused once, the site vouches
        // for them, and the second try goes through.
        const created = await asFounder(
          () =>
            host.procedure(agent, 'org.atgrp.internal.createGroup', {
              handle,
              displayName: input.name,
              ...(input.description ? { description: input.description } : {}),
              joinPolicy: 'approval',
              // Even a private group's name and description stay readable, so people can find it and ask to join.
              metaPublicRead: true,
            }),
          (e) => isXrpcError(e, 'NotAllowed'),
          site ? vouchFor(agent) : null,
        );
        const groupDid = typeof created.did === 'string' ? created.did : '';
        if (!isDid(groupDid)) throw new ApiError('UpstreamFailure', 'The group host did not say which group it made.');
        log.info('group created', { group: groupDid });

        try {
          // The indexer: Dog Park's service account, admitted with the bot role that reads every space.
          const join = await host.procedure(service, 'org.atgrp.requestJoin', { group: groupDid, message: SERVICE_JOIN_MESSAGE });
          const members = await host.asGroup(agent, groupDid, spaceUri(membersOf(groupDid)));
          await members.call('com.atproto.space.applyWrites', {
            writes: [
              {
                $type: 'com.atproto.space.applyWrites#create',
                collection: NSID.atgrpRole,
                rkey: BUILTIN_ROLES.app,
                value: {
                  $type: NSID.atgrpRole,
                  displayName: 'App',
                  description: 'Keeps the app in sync with this group.',
                  bot: true,
                  // The admin set, used only to delete the group for its community's admins
                  // (`deleteGroupForCommunity`); see `BOT_ROLE_PERMISSIONS`.
                  permissions: [...BOT_ROLE_PERMISSIONS],
                  canAssign: [],
                },
              },
              ...(join.status === 'admitted'
                ? []
                : [
                    {
                      $type: 'com.atproto.space.applyWrites#create',
                      collection: NSID.atgrpMembership,
                      rkey: service.did,
                      value: { $type: NSID.atgrpMembership, roles: [BUILTIN_ROLES.member, BUILTIN_ROLES.app], createdAt: nowIso(now) },
                    },
                  ]),
            ],
          });
          await confirm(service, groupDid);

          const { state } = await view(groupDid, false);
          const roles = rolePermissions(state);
          const boardUri = spaceUri(boardOf(groupDid));
          const eventsUri = spaceUri(eventsOf(groupDid));
          await (await host.asGroup(agent, groupDid, boardUri)).call(
            'com.atproto.space.createSpace',
            { spaceType: NSID.boardSpace, skey: SELF, policy: boardPolicy(roles, input.isPublic) },
            false,
          );
          await (await host.asGroup(agent, groupDid, eventsUri)).call(
            'com.atproto.space.createSpace',
            { spaceType: NSID.eventsSpace, skey: SELF, policy: eventsPolicy(roles, input.isPublic) },
            false,
          );
          // The board token above only made the space; its writes come from the policy just set.
          const board = await host.asGroup(agent, groupDid, boardUri, true);
          await board.call('com.atproto.space.putRecord', {
            collection: NSID.settings,
            rkey: SELF,
            record: { ...input.settings, $type: NSID.settings },
          });
          if (input.joinPolicy !== 'approval') {
            const meta = await host.asGroup(agent, groupDid, spaceUri(metaOf(groupDid)));
            await meta.call('com.atproto.space.putRecord', {
              collection: NSID.atgrpConfig,
              rkey: SELF,
              record: { $type: NSID.atgrpConfig, joinPolicy: input.joinPolicy },
            });
          }
          for (const space of [boardOf(groupDid), eventsOf(groupDid), membersOf(groupDid), metaOf(groupDid)]) {
            await gateway.watchSpace(space).catch((e) => log.info('watch failed', { space: spaceUri(space), error: (e as Error)?.message }));
          }
          return (await view(groupDid)).state;
        } catch (e) {
          // Part of a group is no use to its founder and would sit in no app's list.
          await host
            .procedure(agent, 'org.atgrp.internal.deleteGroup', { group: groupDid })
            .catch((gone: unknown) => log.warn('could not delete a half-made group', { group: groupDid, error: (gone as Error)?.message }));
          throw e;
        }
      });
    },

    async readGroup(groupDid) {
      if (!isDid(groupDid)) return null;
      try {
        return (await readGroupView(host, service, reading, groupDid))?.state ?? null;
      } catch (e) {
        // Gone, switched off, or no longer readable by the service account: nothing the index can keep.
        if (isXrpcError(e, 'GroupNotFound', 'NotFound', 'NotAMember', 'RepoDeactivated', 'RepoNotFound', 'SpaceNotFound', 'SpaceDeleted', 'AccountNotAuthorized')) return null;
        throw toApiError(e, 'read the group');
      }
    },

    async updateGroup({ actor, groupDid, name, description, joinPolicy, isPublic }) {
      return guard('update the group', async () => {
        if (name !== undefined || description !== undefined) {
          // Keep what other apps put in the about record (avatar, website).
          let about: Record<string, unknown> = {};
          for await (const rec of reading.records(metaOf(groupDid))) {
            if (rec.ref.repo === groupDid && rec.ref.collection === NSID.atgrpAbout && rec.ref.rkey === SELF && rec.value && typeof rec.value === 'object') {
              about = { ...(rec.value as Record<string, unknown>) };
            }
          }
          if (name !== undefined) about.displayName = name;
          if (description !== undefined) about.description = description;
          const meta = await groupWriter(actor, groupDid, metaOf(groupDid));
          await meta.call('com.atproto.space.putRecord', {
            collection: NSID.atgrpAbout,
            rkey: SELF,
            record: { ...about, $type: NSID.atgrpAbout },
          });
        }
        if (joinPolicy !== undefined) {
          const meta = await groupWriter(actor, groupDid, metaOf(groupDid));
          await meta.call('com.atproto.space.putRecord', {
            collection: NSID.atgrpConfig,
            rkey: SELF,
            record: { $type: NSID.atgrpConfig, joinPolicy },
          });
        }
        if (isPublic !== undefined) await syncPolicies(actor, groupDid, { isPublic });
      });
    },

    async deleteGroup({ actor, groupDid }) {
      return guard('delete the group', async () => {
        await host.procedure(await agentFor(actor), 'org.atgrp.internal.deleteGroup', { group: groupDid });
      });
    },

    async deleteGroupForCommunity({ groupDid }) {
      return guard('delete the group', async () => {
        await host.procedure(service, 'org.atgrp.internal.deleteGroup', { group: groupDid });
      });
    },

    async findGroupByAddress(address) {
      if (!isGroupAddress(address)) throw invalid('That is not a group address.');
      // The host answers its own accounts' handles to anyone, and only while the handle is current.
      try {
        const out = await host.publicQuery('com.atproto.identity.resolveHandle', { handle: `${address}${a.groupHandleDomain}` });
        return typeof out.did === 'string' && isDid(out.did) ? out.did : null;
      } catch (e) {
        if (isXrpcError(e, 'HandleNotFound', 'NotFound')) return null;
        throw toApiError(e, 'look for the group');
      }
    },

    async setGroupHandle({ actor, groupDid, handle }) {
      if (!isHandle(handle)) throw invalid('That is not a handle.');
      return guard('give the group its address', async () => {
        // The host resolves the handle itself (its own /.well-known/atproto-did, then DNS) and
        // refuses with `NotPointing` until it names the group; the caller needs `group.configure`.
        await host.procedure(await agentFor(actor), 'org.atgrp.internal.updateGroupHandle', { group: groupDid, handle });
      });
    },

    async putGroupRecord({ actor, groupDid, collection, rkey, record }) {
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      return guard('publish the group’s record', async () => {
        // A token for the board carries `repo:<collection>` for what the actor may write there as
        // the group; an admin may write any collection there, so it may publish any.
        const writer = await groupWriter(actor, groupDid, boardOf(groupDid));
        if (record === null) {
          await writer.call('com.atproto.repo.deleteRecord', { collection, rkey }, false);
        } else {
          await writer.call('com.atproto.repo.putRecord', { collection, rkey, record: { ...record, $type: collection } }, false);
        }
      });
    },

    // ----- Membership --------------------------------------------------------------------------

    async requestJoin({ actor, groupDid, message }) {
      return guard('ask to join', async () => {
        const agent = await agentFor(actor);
        const out = await (await hostOf(groupDid)).procedure(agent, 'org.atgrp.requestJoin', { group: groupDid, ...(message ? { message } : {}) });
        if (out.status !== 'admitted') return 'pending';
        await confirm(agent, groupDid);
        return 'admitted';
      });
    },

    async cancelJoinRequest({ actor, groupDid }) {
      return guard('cancel your request', async () => {
        await (await hostOf(groupDid)).procedure(await agentFor(actor), 'org.atgrp.cancelJoinRequest', { group: groupDid });
      });
    },

    async leaveGroup({ actor, groupDid }) {
      return guard('leave the group', async () => {
        const agent = await agentFor(actor);
        const at = await hostOf(groupDid);
        await at.procedure(agent, 'org.atgrp.leaveGroup', { group: groupDid });
        at.forget(actor);
        // Their confirmation is theirs to clear; it no longer means anything once they have left.
        await xrpcProcedure(agent.fetchHandler, 'com.atproto.space.deleteRecord', {
          space: spaceUri(membersOf(groupDid)),
          repo: actor,
          collection: NSID.atgrpConfirmation,
          rkey: SELF,
        }).catch(() => undefined);
      });
    },

    async listJoinRequests({ actor, groupDid }) {
      return guard('list requests to join', async () => waitingToJoin(await agentFor(actor), groupDid));
    },

    async decideJoinRequest({ actor, groupDid, memberDid, approve }) {
      return guard(approve ? 'approve that request' : 'decline that request', async () => {
        const agent = await agentFor(actor);
        if (!approve) {
          await host.procedure(agent, 'org.atgrp.denyJoinRequest', { group: groupDid, member: memberDid });
          return;
        }
        // The group host has no "approve": admitting is writing a membership, which it accepts for
        // anyone. So the request is checked here, at the host, where requests made through other
        // apps are too. Without it an admin could make a member of someone who never asked, and
        // the confirmation below would be written with that person's session.
        if (!(await waitingToJoin(agent, groupDid)).some((r) => r.memberDid === memberDid)) throw notFound('That request to join');
        // Admitting is writing their membership as the group, with the roles new members get.
        const group = await host.query(agent, 'org.atgrp.internal.getGroup', { group: groupDid });
        const defaults = (Array.isArray(group.roles) ? group.roles : [])
          .map((r) => (r ?? {}) as Record<string, unknown>)
          .filter((r) => r.default === true && typeof r.key === 'string')
          .map((r) => r.key as string);
        const roles = [...new Set([BUILTIN_ROLES.member, ...defaults])];
        const members = await groupWriter(actor, groupDid, membersOf(groupDid));
        await members.call('com.atproto.space.putRecord', {
          collection: NSID.atgrpMembership,
          rkey: memberDid,
          record: { $type: NSID.atgrpMembership, roles, createdAt: nowIso(now) },
        });
        // Their half of the membership is theirs to write, and they are not the one making this
        // request. We hold their session from when they asked to join, so write it now; if that
        // session has lapsed the membership still stands, unconfirmed.
        try {
          await confirm(await agentFor(memberDid), groupDid);
        } catch (e) {
          log.info('approved member not confirmed', { did: memberDid, error: (e as Error)?.message });
        }
      });
    },

    async invite({ actor, groupDid, memberDid, message }) {
      if (!isDid(memberDid)) throw invalid('That account is not valid.');
      return guard('send the invitation', async () => {
        const inbox = spaceUri({ authority: memberDid, type: NSID.atgrpInbox, skey: SELF });
        const writer = await groupWriter(actor, groupDid, inbox);
        await writer.call('com.atproto.space.createRecord', {
          collection: NSID.atgrpInvite,
          record: { $type: NSID.atgrpInvite, createdAt: nowIso(now), ...(message ? { message } : {}) },
        });
      });
    },

    async revokeInvite({ actor, groupDid, memberDid }) {
      return guard('take back the invitation', async () => {
        const agent = await agentFor(actor);
        let uri: string | undefined;
        let cursor: string | undefined;
        for (let page = 0; page < 50 && !uri; page++) {
          const res = await host.query(agent, 'org.atgrp.internal.listInvites', { group: groupDid, limit: 100, cursor });
          for (const inv of Array.isArray(res.invites) ? res.invites : []) {
            const v = (inv ?? {}) as Record<string, unknown>;
            if (v.invitee === memberDid && typeof v.uri === 'string') uri = v.uri;
          }
          cursor = typeof res.cursor === 'string' && res.cursor ? res.cursor : undefined;
          if (!cursor) break;
        }
        const rkey = uri?.split('/').pop();
        if (!rkey) throw notFound('That invitation');
        const writer = await host.asGroup(agent, groupDid, spaceUri({ authority: memberDid, type: NSID.atgrpInbox, skey: SELF }));
        await writer.call('com.atproto.space.deleteRecord', { collection: NSID.atgrpInvite, rkey });
      });
    },

    async respondToInvite({ actor, groupDid, accept }) {
      return guard(accept ? 'accept the invitation' : 'decline the invitation', async () => {
        const agent = await agentFor(actor);
        const at = await hostOf(groupDid);
        if (!accept) {
          await at.procedure(agent, 'org.atgrp.internal.declineInvite', { group: groupDid });
          return 'declined';
        }
        // A waiting invite admits its invitee whatever the join policy.
        const out = await at.procedure(agent, 'org.atgrp.requestJoin', { group: groupDid });
        if (out.status !== 'admitted') {
          // No invite was waiting after all, and the request just made would wait for approval.
          await at.procedure(agent, 'org.atgrp.cancelJoinRequest', { group: groupDid }).catch(() => undefined);
          throw notFound('That invitation');
        }
        await confirm(agent, groupDid);
        return 'admitted';
      });
    },

    async setMemberRoles({ actor, groupDid, memberDid, roles }) {
      return guard('change their roles', async () => {
        if (memberDid === service.did) throw forbidden('That member is the app itself.');
        const next = [...new Set([BUILTIN_ROLES.member, ...roles])];
        if (next.includes(BUILTIN_ROLES.app)) throw forbidden('That role belongs to the app itself.');
        const existing = base.index.getMembership(groupDid, memberDid);
        const members = await groupWriter(actor, groupDid, membersOf(groupDid));
        await members.call('com.atproto.space.putRecord', {
          collection: NSID.atgrpMembership,
          rkey: memberDid,
          record: {
            $type: NSID.atgrpMembership,
            roles: next,
            createdAt: new Date(existing?.joinedAt || now()).toISOString(),
          },
        });
        host.forget(memberDid);
      });
    },

    async removeMember({ actor, groupDid, memberDid }) {
      if (memberDid === service.did) throw forbidden('The app needs to stay in the group to keep it in sync.');
      return guard('remove that member', async () => {
        const members = await groupWriter(actor, groupDid, membersOf(groupDid));
        await members.call('com.atproto.space.deleteRecord', { collection: NSID.atgrpMembership, rkey: memberDid });
        host.forget(memberDid);
      });
    },

    async putRole({ actor, groupDid, role }) {
      if (role.roleId === BUILTIN_ROLES.admin || role.roleId === BUILTIN_ROLES.app) {
        throw forbidden('That role is built in and cannot be changed.');
      }
      return guard('save the role', async () => {
        const { state } = await view(groupDid);
        const existing = state.roles.find((r) => r.roleId === role.roleId);
        const members = await groupWriter(actor, groupDid, membersOf(groupDid));
        await members.call('com.atproto.space.putRecord', {
          collection: NSID.atgrpRole,
          rkey: role.roleId,
          record: {
            $type: NSID.atgrpRole,
            displayName: role.displayName,
            description: role.description,
            permissions: role.permissions,
            canAssign: role.canAssign,
            ...(existing?.isDefault ? { default: true } : {}),
          },
        });
        await syncPolicies(actor, groupDid);
        // Holders' cached group tokens carry the old scope.
        for (const m of state.members) if (m.roles.includes(role.roleId)) host.forget(m.did);
      });
    },

    async deleteRole({ actor, groupDid, roleId }) {
      if (roleId === BUILTIN_ROLES.admin || roleId === BUILTIN_ROLES.app || roleId === BUILTIN_ROLES.member) {
        throw forbidden('That role is built in and cannot be deleted.');
      }
      return guard('delete the role', async () => {
        const { state } = await view(groupDid);
        const role = state.roles.find((r) => r.roleId === roleId);
        if (!role) throw notFound('That role');
        if (role.isDefault || role.isBot) throw forbidden('That role is built in and cannot be deleted.');
        // The host refuses to delete a role someone holds or a policy names, so take it off both first.
        const members = await groupWriter(actor, groupDid, membersOf(groupDid));
        for (const m of state.members.filter((m) => m.roles.includes(roleId))) {
          await members.call('com.atproto.space.putRecord', {
            collection: NSID.atgrpMembership,
            rkey: m.did,
            record: {
              $type: NSID.atgrpMembership,
              roles: m.roles.filter((r) => r !== roleId),
              createdAt: new Date(m.joinedAt || now()).toISOString(),
            },
          });
          host.forget(m.did);
        }
        await syncPolicies(actor, groupDid, { without: roleId });
        await members.call('com.atproto.space.deleteRecord', { collection: NSID.atgrpRole, rkey: roleId });
      });
    },

    // ----- Group-authored records and spaces ---------------------------------------------------

    async putSettings({ actor, groupDid, record }) {
      return guard('save the settings', async () => {
        const board = await groupWriter(actor, groupDid, boardOf(groupDid));
        return written(await board.call('com.atproto.space.putRecord', { collection: NSID.settings, rkey: SELF, record: { ...record, $type: NSID.settings } }));
      });
    },

    async putFlair({ actor, groupDid, roleId, record }) {
      if (!isRecordKey(roleId)) throw invalid('That role is not valid.');
      return guard('save the flair', async () => {
        const board = await groupWriter(actor, groupDid, boardOf(groupDid));
        return written(await board.call('com.atproto.space.putRecord', { collection: NSID.flair, rkey: roleId, record: { ...record, $type: NSID.flair } }));
      });
    },

    async deleteFlair({ actor, groupDid, roleId }) {
      return guard('remove the flair', async () => {
        const board = await groupWriter(actor, groupDid, boardOf(groupDid));
        await board.call('com.atproto.space.deleteRecord', { collection: NSID.flair, rkey: roleId });
      });
    },

    async createChannel({ actor, groupDid, skey, info, readRoles }) {
      if (!isRecordKey(skey)) throw invalid('That channel key is not valid.');
      return guard('make the channel', async () => {
        const space: SpaceRef = { authority: groupDid, type: NSID.channelSpace, skey };
        const { state } = await view(groupDid);
        const known = new Set(state.roles.map((r) => r.roleId));
        for (const r of readRoles) if (!known.has(r)) throw invalid(`There is no role "${r}".`);
        const uri = spaceUri(space);
        await (await groupWriter(actor, groupDid, uri)).call(
          'com.atproto.space.createSpace',
          { spaceType: NSID.channelSpace, skey, policy: channelPolicy(rolePermissions(state), readRoles) },
          false,
        );
        const writer = await groupWriter(actor, groupDid, uri, true);
        await writer.call('com.atproto.space.putRecord', { collection: NSID.channelInfo, rkey: SELF, record: { ...info, $type: NSID.channelInfo } });
        await gateway.watchSpace(space).catch((e) => log.info('watch failed', { space: uri, error: (e as Error)?.message }));
        return space;
      });
    },

    async updateChannel({ actor, space, info, readRoles }) {
      return guard('update the channel', async () => {
        const groupDid = space.authority;
        if (readRoles) {
          const { state } = await view(groupDid);
          const writer = await groupWriter(actor, groupDid, space, true);
          await writer.call('com.atproto.space.updateSpace', { policy: channelPolicy(rolePermissions(state), readRoles) });
        }
        if (info) {
          const writer = await groupWriter(actor, groupDid, space);
          await writer.call('com.atproto.space.putRecord', { collection: NSID.channelInfo, rkey: SELF, record: { ...info, $type: NSID.channelInfo } });
        }
      });
    },

    async deleteChannel({ actor, space }) {
      return guard('delete the channel', async () => {
        const writer = await groupWriter(actor, space.authority, space, true);
        await writer.call('com.atproto.space.deleteSpace', {});
      });
    },

    async putEvent({ actor, groupDid, rkey, record }) {
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      return guard('save the event', async () => {
        const events = await groupWriter(actor, groupDid, eventsOf(groupDid));
        return written(await events.call('com.atproto.space.putRecord', { collection: NSID.event, rkey, record: { ...record, $type: NSID.event } }));
      });
    },

    async deleteEvent({ actor, ref }) {
      return guard('delete the event', async () => {
        const events = await groupWriter(actor, ref.authority, eventsOf(ref.authority));
        await events.call('com.atproto.space.deleteRecord', { collection: NSID.event, rkey: ref.rkey });
      });
    },

    // ----- Moderation --------------------------------------------------------------------------

    async setTakedown({ actor, groupDid, uri, hidden }) {
      const ref = parseRecordUri(uri);
      if (!ref || ref.authority !== groupDid) throw invalid('That is not a record of this group.');
      return guard(hidden ? 'hide that' : 'show that again', async () => {
        // The label sits beside its subject, in the same space.
        const writer = await groupWriter(actor, groupDid, { authority: ref.authority, type: ref.type, skey: ref.skey });
        const rkey = takedownKey(uri);
        if (hidden) {
          await writer.call('com.atproto.space.putRecord', {
            collection: NSID.label,
            rkey,
            record: { $type: NSID.label, uri, val: '!takedown', cts: nowIso(now) },
          });
        } else {
          await writer.call('com.atproto.space.deleteRecord', { collection: NSID.label, rkey }).catch((e) => {
            if (!isXrpcError(e, 'RecordNotFound')) throw e;
          });
        }
      });
    },

    async submitReport({ actor, groupDid, subject, reason, text }) {
      return guard('send the report', async () => {
        await (await hostOf(groupDid)).procedure(await agentFor(actor), 'org.atgrp.mod.submitReport', {
          group: groupDid,
          subject,
          reasonType: REASONS[reason] ?? REASONS.other,
          ...(text ? { reason: text } : {}),
        });
      });
    },

    async listModQueue({ actor, groupDid }) {
      return guard('read the reports', async () => {
        const agent = await agentFor(actor);
        const out: ModQueueItem[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 10; page++) {
          const res = await host.query(agent, 'org.atgrp.mod.querySubjects', { group: groupDid, sort: 'updated', limit: 100, cursor });
          for (const s of Array.isArray(res.subjects) ? res.subjects : []) {
            const v = (s ?? {}) as Record<string, unknown>;
            if (typeof v.subject !== 'string') continue;
            const updatedAt = typeof v.updatedAt === 'string' ? Date.parse(v.updatedAt) : NaN;
            out.push({
              subject: v.subject,
              status: v.status === 'resolved' ? 'resolved' : 'open',
              reportCount: typeof v.reportCount === 'number' ? v.reportCount : 0,
              updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
            });
          }
          cursor = typeof res.cursor === 'string' && res.cursor ? res.cursor : undefined;
          if (!cursor) break;
        }
        return out;
      });
    },

    async resolveModSubject({ actor, groupDid, subject }) {
      return guard('resolve the report', async () => {
        await host.procedure(await agentFor(actor), 'org.atgrp.mod.updateSubject', { group: groupDid, subject, status: 'resolved' });
      });
    },

    // ----- Reading spaces, for the reconciler --------------------------------------------------

    readSpace(space, unread): AsyncIterable<SpaceRecord> {
      return reading.records(space, unread);
    },

    async readTakedowns(space) {
      const prefix = `${spaceUri(space)}/`;
      const out = new Set<string>();
      const at = now();
      for await (const rec of reading.records(space)) {
        if (rec.ref.repo !== space.authority || rec.ref.collection !== NSID.label) continue;
        const v = (rec.value ?? {}) as Record<string, unknown>;
        if (v.val !== '!takedown' || typeof v.uri !== 'string' || !v.uri.startsWith(prefix)) continue;
        if (v.neg === true) continue;
        const exp = typeof v.exp === 'string' ? Date.parse(v.exp) : NaN;
        if (Number.isFinite(exp) && exp <= at) continue;
        out.add(v.uri);
      }
      return out;
    },

    spaceRevision(space, since) {
      return reading.revision(space, since);
    },

    async watchSpace(space) {
      await reading.watch(space, notifyProvider);
    },

    async listServiceGroups() {
      const out: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 1000; page++) {
        const res = await host.query(service, 'org.atgrp.internal.getActorGroups', { actor: service.did, limit: 100, cursor });
        for (const g of Array.isArray(res.groups) ? res.groups : []) {
          const did = ((g ?? {}) as Record<string, unknown>).did;
          if (typeof did === 'string' && isDid(did)) out.push(did);
        }
        cursor = typeof res.cursor === 'string' && res.cursor ? res.cursor : undefined;
        if (!cursor) break;
      }
      return out;
    },
  };

  return gateway;
}
