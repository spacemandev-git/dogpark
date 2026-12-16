/**
 * The gateway: every call the API makes to a PDS or to the group host goes through this interface.
 *
 * Two implementations exist. `live/` talks to real servers (`com.atproto.space.*`, `org.atgrp.*`).
 * `memory/` keeps everything in process and backs `DEV_AUTH=1` and the tests. Route code depends
 * on this interface alone. Neither signs anyone in: that is the site's, and the live gateway acts
 * through the OAuth sessions the site stores (`people.ts`).
 *
 * `actor` is always the DID of the signed-in person on whose authority the call is made. The live
 * gateway uses that person's OAuth session, and for group-authored writes a group token the group
 * host issues for them, so the remote server enforces what their roles allow. A call the remote
 * server refuses surfaces as an `ApiError` (`Forbidden`, `NotFound`, `Conflict`,
 * `SpacesUnsupported`, `UpstreamFailure`).
 */

import type {
  ChannelInfoRecord,
  EventRecord,
  FlairRecord,
  JoinPolicy,
  ProfileRecord,
  ReportReason,
  SettingsRecord,
  SpaceRecordRef,
  SpaceRef,
} from '@dogpark/shared';

export interface WrittenRecord {
  /** Space record URI, or an `at://` URI for a public-repo record. */
  uri: string;
  cid: string;
}

/** A record as read back from a space. `value` is untrusted: validate before use. */
export interface SpaceRecord {
  ref: SpaceRecordRef;
  uri: string;
  cid: string;
  value: unknown;
}

export interface GroupRoleState {
  roleId: string;
  displayName: string;
  description: string;
  permissions: string[];
  canAssign: string[];
  isDefault: boolean;
  isBot: boolean;
}

export interface GroupMemberState {
  did: string;
  roles: string[];
  joinedAt: number;
  confirmed: boolean;
}

/** Everything the group host knows about a group that the index keeps. */
export interface GroupState {
  did: string;
  handle: string;
  displayName: string;
  description: string;
  /** Blob reference of the avatar on the group host, if any; the gateway exposes it as a URL. */
  avatarUrl: string;
  joinPolicy: JoinPolicy;
  /** Whether the board space is readable by anyone (`publicRead`). */
  boardPublic: boolean;
  roles: GroupRoleState[];
  members: GroupMemberState[];
  /** Channel spaces of the group, with the role IDs that may read each (empty: every member). */
  channels: { space: SpaceRef; readRoles: string[] }[];
  /**
   * Members whose own repo could not be read this time (their server failed or misbehaved): their
   * `confirmed` is unknown and shows false. Absent when every repo was read.
   */
  unreadWriters?: string[];
}

export interface JoinRequestState {
  memberDid: string;
  message: string;
  createdAt: number;
}

export interface CreateGroupInput {
  actor: string;
  name: string;
  /** One DNS label under the group host's handle domain. */
  address: string;
  description: string;
  joinPolicy: JoinPolicy;
  /** Whether the board and meta spaces are readable by anyone. */
  isPublic: boolean;
  settings: SettingsRecord;
}

export interface RoleWrite {
  roleId: string;
  displayName: string;
  description: string;
  permissions: string[];
  canAssign: string[];
}

export interface ModQueueItem {
  subject: string;
  status: 'open' | 'resolved';
  reportCount: number;
  updatedAt: number;
}

export interface Gateway {
  // ----- People -------------------------------------------------------------------------------
  /**
   * Readies a member the site has signed in, the first time the API sees them in this process.
   * The live gateway makes their `org.atgrp.inbox` space, where groups write invitations, without
   * holding up the request; the memory gateway registers the account. Never needed for reading.
   */
  welcome(person: { did: string; handle: string }): Promise<void>;
  resolveHandle(handle: string): Promise<string | null>;
  /** The handle a DID currently claims, verified both ways. */
  handleOf(did: string): Promise<string | null>;
  /**
   * A service-auth token from `actor`'s PDS for one method (`lxm`) of the service `aud`, good for a
   * minute: how a member is vouched for at another deployment (docs/federation.md, "Session").
   */
  serviceAuth(input: { actor: string; aud: string; lxm: string }): Promise<string>;
  /**
   * The deployment a group says it lives on (`did:web:<host>`): the `service` of the public
   * `space.dogpark.home/self` record in its repo, read without signing in from the host its DID
   * document names, and cached for some minutes. Null when it has none or it could not be read.
   */
  deploymentOf(groupDid: string): Promise<string | null>;

  // ----- A person's own records ----------------------------------------------------------------
  putProfile(actor: string, record: ProfileRecord): Promise<WrittenRecord>;
  /**
   * Removes the actor's `space.dogpark.profile` record from their public repo, for a member the
   * site does not list. Nothing happens when there is none (the PDS makes no commit for it).
   */
  deleteProfile(actor: string): Promise<void>;
  /** Creates or replaces a record in the actor's own repo in a space. */
  putRecord(input: {
    actor: string;
    space: SpaceRef;
    collection: string;
    rkey: string;
    record: Record<string, unknown>;
  }): Promise<WrittenRecord>;
  /** Deletes one of the actor's own records. */
  deleteRecord(input: { actor: string; ref: SpaceRecordRef }): Promise<void>;

  // ----- Groups --------------------------------------------------------------------------------
  checkGroupAddress(address: string): Promise<{ available: boolean; handle: string }>;
  /**
   * Starts a group with `actor` as founder and admin, and prepares it for the social space: the board and
   * events spaces with their policies, the `dogpark-app` bot role held by the service account, and
   * the settings record. Answers the group as it stands afterwards.
   */
  createGroup(input: CreateGroupInput): Promise<GroupState>;
  /** Reads a group's current state as the service account. Null if it is gone or is not an Dog Park group. */
  readGroup(groupDid: string): Promise<GroupState | null>;
  updateGroup(input: {
    actor: string;
    groupDid: string;
    name?: string;
    description?: string;
    joinPolicy?: JoinPolicy;
    isPublic?: boolean;
  }): Promise<void>;
  deleteGroup(input: { actor: string; groupDid: string }): Promise<void>;
  /**
   * Deletes a group as the service account, for an admin of the community it belongs to who is
   * not one of its own admins. The route checks that right first; this checks nothing of the
   * person. It is the only thing the service account's admin permission set (on the bot role,
   * `BOT_ROLE_PERMISSIONS`) is ever used for.
   */
  deleteGroupForCommunity(input: { groupDid: string }): Promise<void>;
  /**
   * The group whose address (one label under the group host's handle domain) is `address`, while
   * that is still its handle; null when there is none. Read without signing in. Provisioning asks
   * it after a crash, before starting a community's home group again.
   */
  findGroupByAddress(address: string): Promise<string | null>;
  /**
   * Gives the group `handle`, a name outside the group host's handle domain that already names the
   * group (its `/.well-known/atproto-did` answers the group's DID), as `actor`, who must be allowed
   * to configure the group. Giving it the handle it already has succeeds.
   */
  setGroupHandle(input: { actor: string; groupDid: string; handle: string }): Promise<void>;
  /**
   * Writes a record in the group's public repo as `actor`, who must be able to write any kind of
   * record as the group (its admins), or deletes it when `record` is null.
   */
  putGroupRecord(input: { actor: string; groupDid: string; collection: string; rkey: string; record: Record<string, unknown> | null }): Promise<void>;

  // ----- Membership ----------------------------------------------------------------------------
  /** Asks to join. On `admitted`, also writes the person's confirmation. */
  requestJoin(input: { actor: string; groupDid: string; message?: string }): Promise<'admitted' | 'pending'>;
  cancelJoinRequest(input: { actor: string; groupDid: string }): Promise<void>;
  leaveGroup(input: { actor: string; groupDid: string }): Promise<void>;
  listJoinRequests(input: { actor: string; groupDid: string }): Promise<JoinRequestState[]>;
  decideJoinRequest(input: { actor: string; groupDid: string; memberDid: string; approve: boolean }): Promise<void>;
  invite(input: { actor: string; groupDid: string; memberDid: string; message?: string }): Promise<void>;
  revokeInvite(input: { actor: string; groupDid: string; memberDid: string }): Promise<void>;
  /** Accepting joins the group; declining removes the invite. */
  respondToInvite(input: { actor: string; groupDid: string; accept: boolean }): Promise<'admitted' | 'declined'>;
  setMemberRoles(input: { actor: string; groupDid: string; memberDid: string; roles: string[] }): Promise<void>;
  removeMember(input: { actor: string; groupDid: string; memberDid: string }): Promise<void>;
  putRole(input: { actor: string; groupDid: string; role: RoleWrite }): Promise<void>;
  deleteRole(input: { actor: string; groupDid: string; roleId: string }): Promise<void>;

  // ----- Group-authored records and spaces -----------------------------------------------------
  putSettings(input: { actor: string; groupDid: string; record: SettingsRecord }): Promise<WrittenRecord>;
  putFlair(input: { actor: string; groupDid: string; roleId: string; record: FlairRecord }): Promise<WrittenRecord>;
  deleteFlair(input: { actor: string; groupDid: string; roleId: string }): Promise<void>;
  /** Makes a channel space with its policy and info record. Answers the channel's space. */
  createChannel(input: {
    actor: string;
    groupDid: string;
    skey: string;
    info: ChannelInfoRecord;
    readRoles: string[];
  }): Promise<SpaceRef>;
  updateChannel(input: {
    actor: string;
    space: SpaceRef;
    info?: ChannelInfoRecord;
    readRoles?: string[];
  }): Promise<void>;
  deleteChannel(input: { actor: string; space: SpaceRef }): Promise<void>;
  putEvent(input: { actor: string; groupDid: string; rkey: string; record: EventRecord }): Promise<WrittenRecord>;
  deleteEvent(input: { actor: string; ref: SpaceRecordRef }): Promise<void>;

  // ----- Moderation ----------------------------------------------------------------------------
  /** Writes or removes the group's `!takedown` label on a record. */
  setTakedown(input: { actor: string; groupDid: string; uri: string; hidden: boolean }): Promise<void>;
  submitReport(input: {
    actor: string;
    groupDid: string;
    subject: string;
    reason: ReportReason;
    text?: string;
  }): Promise<void>;
  listModQueue(input: { actor: string; groupDid: string }): Promise<ModQueueItem[]>;
  resolveModSubject(input: { actor: string; groupDid: string; subject: string }): Promise<void>;

  // ----- Reading spaces, for the reconciler ----------------------------------------------------
  /**
   * Every record currently in a space, across all writers, read as the service account. A writer
   * whose repo could not be read this time (their server failed, was slow, or sent too much) is
   * left out and added to `unread`: the absence of their records then means nothing.
   */
  readSpace(space: SpaceRef, unread?: Set<string>): AsyncIterable<SpaceRecord>;
  /** URIs the group has taken down in a space (unexpired `!takedown` labels by the group). */
  readTakedowns(space: SpaceRef): Promise<Set<string>>;
  /**
   * The space's revision, asked cheaply (the host's writer log after `since`, one request when
   * nothing moved): `since` itself when nothing was written in the space after it, else a later
   * revision, compared as strings. `since` is null, or a revision this answered within the last
   * 72 hours (the host forgets removals after that). Null when the space does not exist. The host
   * does not move it for policy changes, space creation or deletion, or a new handle.
   */
  spaceRevision(space: SpaceRef, since: string | null): Promise<string | null>;
  /** Asks the space's host to call our `notifySpaceUpdate` endpoint when the space changes. */
  watchSpace(space: SpaceRef): Promise<void>;
  /** DIDs of every Dog Park group the service account is a member of. The reconciler's worklist. */
  listServiceGroups(): Promise<string[]>;
}
