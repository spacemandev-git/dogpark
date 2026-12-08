/**
 * The gateway: every call Dog Park makes to a PDS or to the group host goes through this interface.
 *
 * Two implementations exist. `live/` talks to real servers (atproto OAuth, `com.atproto.space.*`,
 * `org.atgrp.*`). `memory/` keeps everything in process and backs `DEV_AUTH=1` and the tests.
 * Route code depends on this interface alone.
 *
 * `actor` is always the DID of the signed-in person on whose authority the call is made. The live
 * gateway uses that person's OAuth session, and for group-authored writes a group token the group
 * host issues for them, so the remote server enforces what their roles allow. A call the remote
 * server refuses surfaces as an `ApiError` (`Forbidden`, `NotFound`, `Conflict`, `UpstreamFailure`).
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

export interface AuthorizeInput {
  /** Handle or DID of an existing account. Omit to send the person to Dog Park's own PDS. */
  identifier?: string;
  /** `signup` opens the PDS's account creation page. */
  mode: 'signin' | 'signup';
  /** Opaque value returned by `completeAuthorization`. */
  state: string;
}

export interface AuthorizedAccount {
  did: string;
  handle: string;
  state: string;
}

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

/** Everything the group host knows about a group that Dog Park indexes. */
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
  // ----- Signing in ----------------------------------------------------------------------------
  /** Where to send the browser to sign in or sign up. */
  authorizeUrl(input: AuthorizeInput): Promise<string>;
  /** Finishes sign-in from the OAuth callback's query. Stores the person's session. */
  completeAuthorization(params: URLSearchParams): Promise<AuthorizedAccount>;
  /** Revokes and forgets the person's atproto session. */
  signOut(did: string): Promise<void>;
  /** Whether a usable atproto session is held for this person. False means they must sign in again. */
  hasSession(did: string): Promise<boolean>;
  resolveHandle(handle: string): Promise<string | null>;
  /** The handle a DID currently claims, verified both ways. */
  handleOf(did: string): Promise<string | null>;

  // ----- A person's own records ----------------------------------------------------------------
  putProfile(actor: string, record: ProfileRecord): Promise<WrittenRecord>;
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
   * Starts a group with `actor` as founder and admin, and prepares it for Dog Park: the board and
   * events spaces with their policies, the `dogpark-app` bot role held by the service account, and
   * the settings record. Answers the group as it stands afterwards.
   */
  createGroup(input: CreateGroupInput): Promise<GroupState>;
  /** Reads a group's current state as the service account. Null if it is gone or is not a Dog Park group. */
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
  /** Every record currently in a space, across all writers, read as the service account. */
  readSpace(space: SpaceRef): AsyncIterable<SpaceRecord>;
  /** URIs the group has taken down in a space (unexpired `!takedown` labels by the group). */
  readTakedowns(space: SpaceRef): Promise<Set<string>>;
  /** Asks the space's host to call our `notifySpaceUpdate` endpoint when the space changes. */
  watchSpace(space: SpaceRef): Promise<void>;
  /** DIDs of every Dog Park group the service account is a member of. The reconciler's worklist. */
  listServiceGroups(): Promise<string[]>;
}
