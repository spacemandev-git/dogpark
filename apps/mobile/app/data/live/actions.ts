/**
 * The live `Actions`: each one calls `@dogpark/client-core` (the API for writes, client reducers
 * for read markers and chats) and rejects with an Error whose message is the API's, written for
 * the person. Screens see the result through the realtime stores, not through return values.
 */

import { get } from 'svelte/store';
import { isApiError } from '@dogpark/client-core';
import type { CheckInResult, EncryptedMediaRef, MediaRef, ReportReason, UserSummary } from '@dogpark/shared';
import { dp } from './client.ts';
import { nativeClientPlatform, toCoreFile } from './platform.ts';
import { promptE2ee, pushState, refreshLocationAccess, refreshPushState } from './source.ts';
import { setThemePreference } from '../../theme/mode.ts';
import { requestPushPermission } from '../../lib/native/push.ts';
import { openLocalFile, writeCacheFile } from '../../lib/native/open-file.ts';
import { openAppSettings } from '../../lib/native/app-settings.ts';
import type { Actions, ContentDraft, PickedFile, UploadProgress } from '../types.ts';

/** How the app shows a photo full screen; `nav/routes.ts` installs it (actions cannot import screens). */
let imageViewer: ((src: string, title: string) => void) | null = null;

export function setImageViewer(show: (src: string, title: string) => void): void {
  imageViewer = show;
}

function content(draft: ContentDraft) {
  const { text, facets } = dp.composer.prepare(draft.text, draft.mentions);
  return { text, facets, mediaIds: draft.mediaIds, ...(draft.embed ? { embed: draft.embed } : {}) };
}

/**
 * Decrypted chat thumbnails, one cache file each, kept for the session so scrolling back past a
 * photo does not fetch it again. Four are fetched at a time: a chat opened on fifty pictures
 * should not ask for fifty files at once ahead of the messages themselves.
 */
const thumbFiles = new Map<string, Promise<string>>();
const THUMBS_KEPT = 300;
let thumbsRunning = 0;
const thumbsWaiting: (() => void)[] = [];

async function inThumbSlot<T>(job: () => Promise<T>): Promise<T> {
  if (thumbsRunning >= 4) await new Promise<void>((go) => thumbsWaiting.push(go));
  thumbsRunning++;
  try {
    return await job();
  } finally {
    thumbsRunning--;
    thumbsWaiting.shift()?.();
  }
}

/** The message of an error as the person should read it. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Try again.';
}

async function upload(file: PickedFile, scope: { kind: 'group' | 'profile'; id: string }, onProgress?: (p: UploadProgress) => void): Promise<MediaRef> {
  const job = dp.media.upload(toCoreFile(file), scope);
  const off = job.state.subscribe((s) => {
    if (s.phase === 'uploading') onProgress?.({ fraction: s.fraction, compressing: false });
    else if (s.phase === 'processing') onProgress?.({ fraction: 1, compressing: s.compressing });
  });
  try {
    const info = await job.done;
    if (info.status === 'failed') throw new Error(info.error || 'The file could not be processed.');
    return {
      id: info.id,
      kind: info.kind,
      mime: info.mime,
      size: info.size,
      ...(info.width ? { width: info.width } : {}),
      ...(info.height ? { height: info.height } : {}),
      ...(info.durationMs ? { durationMs: info.durationMs } : {}),
      ...(info.name ? { name: info.name } : {}),
    };
  } finally {
    off();
  }
}

/** Signs in through the system browser; a sign-in the API refused rejects with its message. */
async function afterSignIn(): Promise<void> {
  const s = dp.session.current;
  if (s.status === 'signedOut' && s.error) throw new Error(s.error);
}

/** Logs how long a passphrase step took (timing only, never the passphrase), for tuning scrypt on phones. */
async function timed(step: string, run: () => Promise<void>): Promise<void> {
  const started = Date.now();
  await run();
  console.log(`Encrypted chat ${step} took ${Date.now() - started} ms`);
}

export const liveActions: Actions = {
  async signInWithHandle(handle) {
    await dp.session.signIn(handle.trim().replace(/^@/, '') || undefined);
    await afterSignIn();
  },
  async createAccount() {
    await dp.session.signUp();
    await afterSignIn();
  },
  async completeSignIn(url) {
    await dp.session.handleAuthRedirect(url);
    await afterSignIn();
  },
  async signInDev(handle) {
    await dp.session.signInDev(handle.trim().replace(/^@/, ''));
  },
  async completeOnboarding({ displayName, location }) {
    // Offer encrypted chat next, unless this account already has a key (signed up elsewhere).
    const me = dp.session.current.status === 'signedIn' ? dp.session.current.me : null;
    promptE2ee.set(!me?.e2ee.publicKey);
    try {
      await dp.session.completeOnboarding(location ? { displayName, location } : { displayName });
    } catch (error) {
      promptE2ee.set(false);
      throw error;
    }
  },
  async setUpEncryption(passphrase, onProgress) {
    await timed('setup', () => dp.e2ee.setup(passphrase, onProgress));
    promptE2ee.set(false);
  },
  async unlockEncryption(passphrase, onProgress) {
    await timed('unlock', () => dp.e2ee.unlock(passphrase, onProgress));
  },
  async resetEncryption(passphrase, onProgress) {
    await timed('reset', () => dp.e2ee.reset(passphrase, onProgress));
  },
  async skipEncryptionSetup() {
    promptE2ee.set(false);
  },
  async signOut(options) {
    promptE2ee.set(false);
    await dp.signOut(options);
  },
  async signOutEverywhere(options) {
    // client-core removes the chat key only once the server has signed everyone out, so a refusal
    // leaves this phone signed in with its key.
    await dp.signOutEverywhere(options);
    promptE2ee.set(false);
  },

  searchGroups: (query) => dp.groups.search(query),
  searchUsers: (query, groupDid) => dp.composer.searchMentions(query, groupDid, 10),
  searchPeople: (query) => dp.profiles.search(query, 20),
  checkGroupAddress: (address) => dp.groups.checkAddress(address),
  async createGroup(draft) {
    const avatar = draft.avatar ? await upload(draft.avatar, { kind: 'profile', id: '' }) : null;
    const banner = draft.banner ? await upload(draft.banner, { kind: 'profile', id: '' }) : null;
    const group = await dp.groups.create({
      name: draft.name,
      address: draft.address,
      description: draft.description,
      visibility: draft.visibility,
      joinPolicy: draft.joinPolicy,
      listed: draft.listed,
      ...(avatar ? { avatarMediaId: avatar.id } : {}),
      ...(banner ? { bannerMediaId: banner.id } : {}),
    });
    return group.did;
  },
  joinGroup: (did, message) => dp.groups.join(did, message),
  // Leaving and withdrawing a pending request are the same call (`POST /api/groups/:did/leave`).
  leaveGroup: (did) => dp.groups.leave(did),
  async respondToInvite(groupDid, accept) {
    await dp.groups.respondToInvite(groupDid, accept);
  },
  async updateGroup(did, patch) {
    const avatar = patch.avatar ? await upload(patch.avatar, { kind: 'group', id: did }) : null;
    const banner = patch.banner ? await upload(patch.banner, { kind: 'group', id: did }) : null;
    await dp.groups.update(did, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
      ...(patch.joinPolicy !== undefined ? { joinPolicy: patch.joinPolicy } : {}),
      ...(patch.listed !== undefined ? { listed: patch.listed } : {}),
      ...(patch.area !== undefined ? { area: patch.area } : {}),
      ...(avatar ? { avatarMediaId: avatar.id } : patch.avatar === null ? { avatarMediaId: null } : {}),
      ...(banner ? { bannerMediaId: banner.id } : patch.banner === null ? { bannerMediaId: null } : {}),
    });
  },
  async saveRole(groupDid, role) {
    await dp.groups.saveRole(groupDid, {
      ...(role.roleId ? { roleId: role.roleId } : {}),
      name: role.name,
      color: role.color,
      emoji: role.emoji,
      powers: role.powers,
      canAssign: role.canAssign,
    });
  },
  deleteRole: (groupDid, roleId) => dp.groups.deleteRole(groupDid, roleId),
  setMemberRoles: (groupDid, memberDid, roles) => dp.groups.setMemberRoles(groupDid, memberDid, roles),
  removeMember: (groupDid, memberDid) => dp.groups.removeMember(groupDid, memberDid),
  decideJoinRequest: (groupDid, memberDid, approve) => dp.groups.decideJoinRequest(groupDid, memberDid, approve),
  invite: (groupDid, did, message) => dp.groups.invite(groupDid, did, message),
  cancelInvite: (groupDid, did) => dp.groups.revokeInvite(groupDid, did),
  hide: (uri, hidden) => (hidden ? dp.moderation.hide(uri) : dp.moderation.restore(uri)),
  resolveReport: (groupDid, subject) => dp.moderation.resolve(groupDid, subject),
  report: (groupDid, subject, reason, text) => dp.moderation.report(groupDid, subject, reason as ReportReason, text),

  async uploadMedia(file, scope, onProgress) {
    if (scope.kind === 'chat') throw new Error('Files in encrypted chats are sent with the message.');
    return upload(file, { kind: scope.kind, id: scope.id }, onProgress);
  },
  previewLink: (url) => dp.composer.embed(url),
  createPost: (groupDid, draft, poll) => dp.feed.createPost(groupDid, { ...content(draft), ...(poll ? { poll } : {}) }),
  vote: (postUri, option) => dp.feed.vote(postUri, option),
  createComment: (postUri, parentUri, draft) => dp.feed.createComment(postUri, { ...content(draft), ...(parentUri ? { parentUri } : {}) }),
  async sendChannelMessage(channelId, draft, replyTo) {
    await dp.channels.send(channelId, { ...content(draft), ...(replyTo ? { replyTo } : {}) });
  },
  markChannelRead: (channelId, seq) => dp.channels.markRead(channelId, seq),
  createChannel: (groupDid, name, description) => dp.channels.create(groupDid, { name, description }),

  async saveEvent(groupDid, uri, draft) {
    const banner = draft.banner ? await upload(draft.banner, { kind: 'group', id: groupDid }) : null;
    const input = {
      name: draft.name,
      description: draft.description,
      startsAt: new Date(draft.startsAt).toISOString(),
      endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : null,
      timezone: draft.timezone,
      location: draft.location,
      showAttendees: draft.showAttendees,
      shareable: draft.shareable,
      requiresApproval: draft.requiresApproval,
      capacity: draft.capacity > 0 ? draft.capacity : null,
      ...(banner ? { bannerMediaId: banner.id } : {}),
    };
    if (uri) {
      await dp.events.edit(uri, input);
      return uri;
    }
    return dp.events.create(groupDid, input);
  },
  cancelEvent: (uri) => dp.events.cancel(uri),
  async rsvp(target, status) {
    if (target.shareToken) return (await dp.events.rsvpShared(target.shareToken, status)).status;
    if (!target.eventUri) throw new Error('That event could not be found.');
    return (await dp.events.rsvp(target.eventUri, status)).status;
  },
  decideRsvp: (eventUri, attendeeDid, accept) => dp.events.decide(eventUri, attendeeDid, accept),
  shareLink: (eventUri) => dp.events.shareLink(eventUri),
  async checkIn(code, eventUri) {
    let result: CheckInResult;
    try {
      result = await dp.events.checkIn(code.trim(), eventUri);
    } catch (error) {
      // Conflict: a ticket for a different event than the one whose door this is.
      if (isApiError(error) && (error.code === 'NotFound' || error.code === 'InvalidRequest' || error.code === 'Forbidden' || error.code === 'Conflict')) return { kind: 'invalid', message: error.message };
      throw error;
    }
    return result.alreadyCheckedInAt ? { kind: 'already', result } : { kind: 'checkedIn', result };
  },
  undoCheckIn: (eventUri, attendeeDid) => dp.events.undoCheckIn(eventUri, attendeeDid),

  async searchChatPeople(query) {
    const found: UserSummary[] = await dp.composer.searchMentions(query, undefined, 15);
    const me = dp.session.myDid;
    const people = found.filter((u) => u.did !== me);
    const rows = await dp.people.fetch(people.map((u) => u.did)).catch(() => new Map());
    return people.map((u) => ({ ...u, canMessage: !!rows.get(u.did)?.e2eePublicKey }));
  },
  async createChat(kind, memberDids, title) {
    if (kind === 'dm') {
      const other = memberDids[0];
      if (!other) throw new Error('Pick someone to message.');
      return dp.chats.openDm(other);
    }
    return dp.chats.createGroup(title, memberDids);
  },
  async sendChatMessage(chatId, draft, replyTo) {
    const { text, facets } = dp.composer.prepare(draft.text, draft.mentions);
    await dp.chats.send(chatId, { text, facets, ...(draft.embed ? { embed: draft.embed } : {}), ...(replyTo !== null ? { replyTo } : {}) });
  },
  async sendChatFiles(chatId, files, text, replyTo) {
    await dp.chats.sendFiles(chatId, files.map(toCoreFile), { text, ...(replyTo !== null ? { replyTo } : {}) });
  },
  retryChatMessage: (clientId) => dp.chats.retry(clientId),
  discardChatMessage: (clientId) => dp.chats.discard(clientId),
  deleteChatMessage: (chatId, seq) => dp.chats.deleteMessage(chatId, seq),
  async openChatAttachment(ref: EncryptedMediaRef) {
    const bytes = await dp.chats.openAttachment(ref);
    const path = writeCacheFile(bytes, ref.name ?? 'attachment', ref.mime);
    if (ref.kind === 'image' && imageViewer) return imageViewer(path, ref.name ?? 'Photo');
    if (!openLocalFile(path, ref.mime)) throw new Error('No app on this phone can open this kind of file.');
  },
  chatThumbnail(ref: EncryptedMediaRef) {
    const thumb = ref.thumb;
    if (!thumb) return Promise.resolve(null);
    let file = thumbFiles.get(thumb.id);
    if (!file) {
      if (thumbFiles.size >= THUMBS_KEPT) thumbFiles.delete(thumbFiles.keys().next().value!);
      file = inThumbSlot(async () => writeCacheFile(await dp.chats.openAttachment(ref, true), `thumb-${thumb.id}.jpg`, 'image/jpeg'));
      thumbFiles.set(thumb.id, file);
      // A failed fetch is tried again the next time the photo is drawn.
      file.catch(() => thumbFiles.delete(thumb.id));
    }
    return file;
  },
  markChatRead: (chatId, seq) => dp.chats.markRead(chatId, seq),
  addChatMembers: (chatId, dids) => dp.chats.addMembers(chatId, dids),
  removeChatMember: (chatId, did) => dp.chats.removeMember(chatId, did),
  leaveChat: (chatId) => dp.chats.leave(chatId),
  renameChat: (chatId, title) => dp.chats.rename(chatId, title),
  setChatMuted: (chatId, muted) => dp.chats.setMuted(chatId, muted),
  muteChat: (chatId, mute) => dp.notifySettings.muteChat(chatId, mute),
  setNotifySettings: (scope, target, settings) => dp.notifySettings.set(scope, target, settings),
  acceptChatKey: (did, publicKey) => dp.e2ee.acceptKey(did, publicKey),
  async openMedia(ref) {
    if (ref.kind === 'image' && imageViewer) return imageViewer(dp.media.url(ref.id), ref.name ?? 'Photo');
    // Video, audio and documents: fetch with the session, then hand to the app that plays or opens it.
    const bytes = await dp.api.fetchBytes(`/media/${encodeURIComponent(ref.id)}`);
    const path = writeCacheFile(bytes, ref.name ?? 'file', ref.mime);
    if (!openLocalFile(path, ref.mime)) throw new Error('No app on this phone can open this kind of file.');
  },

  markNotificationsRead: (upToId) => dp.notifications.markRead(upToId),
  async resolveGroup(handle) {
    if (handle.startsWith('did:')) return handle;
    const mine = get(dp.groups.mine).data.find((g) => g.group.handle === handle);
    if (mine) return mine.group.did;
    const preview = await dp.groups.preview(handle).catch(() => null);
    return preview?.group.did ?? null;
  },
  async updateProfile(input) {
    const avatar = input.avatar ? await upload(input.avatar, { kind: 'profile', id: '' }) : null;
    await dp.session.updateProfile({
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(avatar ? { avatarMediaId: avatar.id } : input.avatar === null ? { avatarMediaId: null } : {}),
    });
  },
  async shareLocation() {
    try {
      return await dp.session.shareLocation();
    } finally {
      void refreshLocationAccess();
    }
  },
  async locateDevice() {
    const location = nativeClientPlatform.location;
    const before = await location.permission();
    if (before === 'denied') return 'denied';
    if (before === 'unsupported') return 'unavailable';
    const point = await location.current({ fresh: true });
    void refreshLocationAccess();
    if (point) return point;
    return (await location.permission()) === 'denied' ? 'denied' : 'unavailable';
  },
  async forgetLocation() {
    await dp.session.forgetLocation();
  },
  openAppSettings() {
    openAppSettings();
  },
  async setTheme(theme) {
    setThemePreference(theme);
  },
  async requestPush() {
    const permission = await requestPushPermission();
    if (permission === 'granted') {
      try {
        await dp.push.register();
      } catch (error) {
        throw new Error(`Notifications are allowed, but Dog Park could not register this phone: ${messageOf(error)}`);
      }
    }
    await refreshPushState();
    return get(pushState);
  },
  async registerPushDevice() {
    // client-core reads the token through `Platform.registerPush` and sends it itself.
    if (get(pushState) === 'granted' || (await dp.push.isRegistered())) await dp.push.register();
  },
};
