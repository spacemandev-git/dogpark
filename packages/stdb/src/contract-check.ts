/**
 * Compile-time proof that the generated bindings implement the contracts: every table row is
 * assignable to its interface in rows.ts, every view and client reducer of contract.ts exists with
 * the right row and argument types, and every service reducer accepts what `service.ts` sends.
 * `tsc` fails on this file the moment the module and the contracts drift apart. Nothing here runs.
 */

import type { ClientReducerName, ClientReducers, ViewName, ViewRow } from './contract.ts';
import type { DbConnection, DbView } from './generated/index.ts';
import type {
  AppSessionRow,
  ChannelMessageRow,
  ChannelReadRow,
  ChannelRow,
  ChatKeyRow,
  ChatMemberRow,
  ChatMessageRow,
  ChatRow,
  CommentRow,
  DmIndexRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  IdentityMapRow,
  JoinRequestRow,
  KvSecretRow,
  MediaRow,
  MembershipRow,
  NotificationRow,
  NotifySettingRow,
  PostRow,
  PushDeviceRow,
  RoleRow,
  RsvpRow,
  TicketRow,
  UserPrivateRow,
  UserRow,
} from './rows.ts';
import type {
  ChannelInput,
  ChannelMessageInput,
  EventInput,
  GroupInput,
  GroupInviteInput,
  JoinRequestInput,
  MembershipInput,
  NotificationInput,
  PostInput,
  RoleInput,
  RsvpInput,
} from './service-index.ts';

type Assert<T extends true> = T;
type Is<A, B> = [A] extends [B] ? true : false;
/** Exact in both directions: same columns, same types. */
type Same<A, B> = Is<A, B> extends true ? Is<B, A> : false;
type CamelCase<S extends string> = S extends `${infer H}_${infer T}` ? `${H}${Capitalize<CamelCase<T>>}` : S;
type RowOf<K> = K extends keyof DbView ? (DbView[K] extends { iter(): IteratorObject<infer R, undefined> } ? R : never) : never;
type Reducers = DbConnection['reducers'];
type ArgsOf<K> = K extends keyof Reducers ? (Reducers[K] extends (args: infer A) => unknown ? A : never) : never;

// ---- Tables: the generated rows are exactly the rows of rows.ts --------------------------

export type TableChecks = [
  Assert<Same<RowOf<'user'>, UserRow>>,
  Assert<Same<RowOf<'userPrivate'>, UserPrivateRow>>,
  Assert<Is<RowOf<'identityMap'>, IdentityMapRow>>,
  Assert<Same<RowOf<'appSession'>, AppSessionRow>>,
  Assert<Same<RowOf<'kvSecret'>, KvSecretRow>>,
  Assert<Same<RowOf<'pushDevice'>, PushDeviceRow>>,
  Assert<Same<RowOf<'group'>, GroupRow>>,
  Assert<Same<RowOf<'role'>, RoleRow>>,
  Assert<Same<RowOf<'membership'>, MembershipRow>>,
  Assert<Same<RowOf<'groupInvite'>, GroupInviteRow>>,
  Assert<Same<RowOf<'joinRequest'>, JoinRequestRow>>,
  Assert<Same<RowOf<'post'>, PostRow>>,
  Assert<Same<RowOf<'comment'>, CommentRow>>,
  Assert<Same<RowOf<'channel'>, ChannelRow>>,
  Assert<Same<RowOf<'channelMessage'>, ChannelMessageRow>>,
  Assert<Same<RowOf<'channelRead'>, ChannelReadRow>>,
  Assert<Same<RowOf<'event'>, EventRow>>,
  Assert<Same<RowOf<'rsvp'>, RsvpRow>>,
  Assert<Same<RowOf<'ticket'>, TicketRow>>,
  Assert<Same<RowOf<'media'>, MediaRow>>,
  Assert<Same<RowOf<'notification'>, NotificationRow>>,
  Assert<Same<RowOf<'notifySetting'>, NotifySettingRow>>,
  Assert<Same<RowOf<'chat'>, ChatRow>>,
  Assert<Same<RowOf<'dmIndex'>, DmIndexRow>>,
  Assert<Same<RowOf<'chatMember'>, ChatMemberRow>>,
  Assert<Same<RowOf<'chatKey'>, ChatKeyRow>>,
  Assert<Same<RowOf<'chatMessage'>, ChatMessageRow>>,
  // The event tables carry the same rows as the tables they shadow.
  Assert<Same<RowOf<'notificationEvent'>, NotificationRow>>,
  Assert<Same<RowOf<'chatMessageEvent'>, ChatMessageRow>>,
];

// ---- Views: each exists under its accessor and returns exactly its contract row -----------

type ViewChecks = { [V in ViewName]: Same<RowOf<CamelCase<V>>, ViewRow<V>> };
export type AllViewsMatch = Assert<ViewChecks[ViewName]>;

// ---- Client reducers: each exists and accepts exactly its contract arguments ---------------

type ReducerChecks = { [R in ClientReducerName]: Same<ArgsOf<CamelCase<R>>, ClientReducers[R]> };
export type AllClientReducersMatch = Assert<ReducerChecks[ClientReducerName]>;

// ---- Service reducers: each accepts what service.ts sends ------------------------------------

export type ServiceChecks = [
  Assert<Is<{ row: UserRow }, ArgsOf<'putUser'>>>,
  Assert<Is<{ row: UserPrivateRow }, ArgsOf<'putUserPrivate'>>>,
  Assert<Is<{ row: AppSessionRow }, ArgsOf<'putSession'>>>,
  Assert<Is<{ tokenHash: string }, ArgsOf<'deleteSession'>>>,
  Assert<Is<{ did: string }, ArgsOf<'deleteSessionsOf'>>>,
  Assert<Is<{ did: string; notBefore: number }, ArgsOf<'revokeIdentity'>>>,
  Assert<Is<{ row: KvSecretRow }, ArgsOf<'putSecret'>>>,
  Assert<Is<{ key: string }, ArgsOf<'deleteSecret'>>>,
  Assert<Is<{ row: PushDeviceRow }, ArgsOf<'putPushDevice'>>>,
  Assert<Is<{ id: string }, ArgsOf<'deletePushDevice'>>>,
  Assert<Is<{ row: GroupInput & { memberCount: number; postSeq: number } }, ArgsOf<'putGroup'>>>,
  Assert<Is<{ did: string }, ArgsOf<'deleteGroup'>>>,
  Assert<Is<{ row: RoleInput & { id: string } }, ArgsOf<'putRole'>>>,
  Assert<Is<{ groupDid: string; roleId: string }, ArgsOf<'deleteRole'>>>,
  Assert<Is<{ row: MembershipInput & { id: string } }, ArgsOf<'putMembership'>>>,
  Assert<Is<{ groupDid: string; memberDid: string }, ArgsOf<'deleteMembership'>>>,
  Assert<Is<{ row: GroupInviteInput & { id: string } }, ArgsOf<'putInvite'>>>,
  Assert<Is<{ groupDid: string; memberDid: string }, ArgsOf<'deleteInvite'>>>,
  Assert<Is<{ row: JoinRequestInput & { id: string } }, ArgsOf<'putJoinRequest'>>>,
  Assert<Is<{ groupDid: string; memberDid: string }, ArgsOf<'deleteJoinRequest'>>>,
  Assert<Is<{ row: PostInput & { seq: number; commentCount: number; pollTally: string } }, ArgsOf<'putPost'>>>,
  Assert<Is<{ postUri: string; voterDid: string; option: number; at: number }, ArgsOf<'setPollVote'>>>,
  Assert<Is<{ uri: string }, ArgsOf<'deletePost'>>>,
  Assert<Is<{ row: CommentRow }, ArgsOf<'putComment'>>>,
  Assert<Is<{ uri: string }, ArgsOf<'deleteComment'>>>,
  Assert<Is<{ uri: string; hidden: boolean }, ArgsOf<'setHidden'>>>,
  Assert<Is<{ row: ChannelInput & { messageSeq: number; lastMessageAt: number } }, ArgsOf<'putChannel'>>>,
  Assert<Is<{ channelId: string }, ArgsOf<'deleteChannel'>>>,
  Assert<Is<{ row: ChannelMessageInput & { seq: number } }, ArgsOf<'putChannelMessage'>>>,
  Assert<Is<{ uri: string }, ArgsOf<'deleteChannelMessage'>>>,
  Assert<Is<{ row: EventInput & { goingCount: number } }, ArgsOf<'putEvent'>>>,
  Assert<Is<{ uri: string }, ArgsOf<'deleteEvent'>>>,
  Assert<Is<RsvpInput, ArgsOf<'setRsvp'>>>,
  Assert<Is<{ eventUri: string; attendeeDid: string }, ArgsOf<'deleteRsvp'>>>,
  Assert<Is<{ eventUri: string; attendeeDid: string; byDid: string; at: number }, ArgsOf<'checkIn'>>>,
  Assert<Is<{ eventUri: string; attendeeDid: string }, ArgsOf<'undoCheckIn'>>>,
  Assert<Is<{ row: MediaRow }, ArgsOf<'putMedia'>>>,
  Assert<Is<{ id: string }, ArgsOf<'deleteMedia'>>>,
  Assert<Is<{ items: (Omit<NotificationInput, 'postUri'> & { id: bigint; readAt: number; postUri: string })[] }, ArgsOf<'notify'>>>,
  Assert<Is<{ did: string; scope: string; target: string; settings: string; updatedAt: number }, ArgsOf<'setNotifySetting'>>>,
  Assert<Is<{ issuer: string; audience: string }, ArgsOf<'configure'>>>,
];
