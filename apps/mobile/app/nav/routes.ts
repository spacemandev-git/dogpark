/**
 * The route table: which screen each place in the app is, and what data and callbacks it gets.
 * This is the only file that joins screens to `data` and `actions` (the seam in `data/index.ts`),
 * so screens stay presentational and the data layer can be swapped without touching them.
 */

import type { ChatNotifySettings, EventNotifySettings, GroupNotifySettings, MediaRef, ReportReason, RsvpStatus } from '@dogpark/shared';
import type { RoleRow } from '@dogpark/stdb';
import { get } from 'svelte/store';
import { data, actions, retry } from '../data/index.ts';
import { setImageViewer } from '../data/live/actions.ts';
import { e2ee } from '../data/live/source.ts';
import { setMediaOpener } from '../data/media.ts';
import type { AdminPage, EventDraft, NotificationItem, PickedFile, UploadProgress } from '../data/types.ts';
import { openExternal } from '../lib/native/open-url.ts';
import { shareText } from '../lib/native/share.ts';
import { pickPicture } from './picture.ts';
import { parseLocation } from '../lib/rows.ts';
import { targetForNotification, type AppTarget } from '../lib/links.ts';
import { toast } from '../ui/toast.ts';
import { back, dismiss, popToRoot, present, push, selectTab, type TabName } from './nav.ts';

import Home from '../screens/home/Home.svelte';
import Settings from '../screens/home/Settings.svelte';
import Groups from '../screens/groups/Groups.svelte';
import Group from '../screens/groups/Group.svelte';
import GroupNotifications from '../screens/groups/GroupNotifications.svelte';
import CreateGroup from '../screens/groups/CreateGroup.svelte';
import GroupAdmin from '../screens/groups/GroupAdmin.svelte';
import AdminSettings from '../screens/groups/AdminSettings.svelte';
import Roles from '../screens/groups/Roles.svelte';
import RoleEdit from '../screens/groups/RoleEdit.svelte';
import AdminMembers from '../screens/groups/AdminMembers.svelte';
import JoinRequests from '../screens/groups/JoinRequests.svelte';
import Invites from '../screens/groups/Invites.svelte';
import ModQueue from '../screens/groups/ModQueue.svelte';
import Composer from '../screens/posts/Composer.svelte';
import Post from '../screens/posts/Post.svelte';
import Channel from '../screens/channels/Channel.svelte';
import Events from '../screens/events/Events.svelte';
import EventScreen from '../screens/events/Event.svelte';
import EventEdit from '../screens/events/EventEdit.svelte';
import EventAdmin from '../screens/events/EventAdmin.svelte';
import CheckIn from '../screens/events/CheckIn.svelte';
import SharedEvent from '../screens/events/SharedEvent.svelte';
import Chats from '../screens/chats/Chats.svelte';
import Chat from '../screens/chats/Chat.svelte';
import NewChat from '../screens/chats/NewChat.svelte';
import ChatMembers from '../screens/chats/ChatMembers.svelte';
import SafetyNumber from '../screens/chats/SafetyNumber.svelte';
import Passphrase from '../screens/chats/Passphrase.svelte';
import Notifications from '../screens/notifications/Notifications.svelte';
import Person from '../screens/people/Person.svelte';
import FindPeople from '../screens/people/FindPeople.svelte';
import ImageViewer from '../screens/media/ImageViewer.svelte';

const link = (url: string) => {
  if (!openExternal(url)) toast('That link cannot be opened.', 'error');
};

const groupOfUri = (uri: string) => /^at:space\/([^/]+)\//.exec(uri)?.[1] ?? '';

const uploadTo = (kind: 'group' | 'chat' | 'profile', id: string) => (file: PickedFile, onProgress: (p: UploadProgress) => void) =>
  actions.uploadMedia(file, { kind, id }, onProgress);

/** For screens that can ask for the person's location: groups with an area, and Settings. */
const locationProps = { onsharelocation: actions.shareLocation, onopensettings: actions.openAppSettings };

const reportIn = (groupDid: string) => (uri: string, reason: ReportReason) => actions.report(groupDid, uri, reason);

/** Opens a screen by name. Everything that navigates goes through here. */
export const go = {
  post(uri: string) {
    push(Post, {
      source: data.post(uri),
      onretry: retry,
      ongroup: go.group,
      onperson: go.person,
      onlink: link,
      onmedia: go.media,
      onvote: actions.vote,
      searchUsers: (q: string) => actions.searchUsers(q, groupOfUri(uri)),
      upload: uploadTo('group', groupOfUri(uri)),
      oncomment: (parentUri: string | null, draft: Parameters<typeof actions.createComment>[2]) => actions.createComment(uri, parentUri, draft).then(() => undefined),
      onhide: actions.hide,
      onreport: reportIn(groupOfUri(uri)),
      ...locationProps,
    });
  },

  group(did: string, tab = 0) {
    push(Group, {
      source: data.group(did),
      tab,
      onretry: retry,
      onpost: go.post,
      onvote: actions.vote,
      onperson: go.person,
      onlink: link,
      onevent: go.event,
      onchannel: go.channel,
      oncompose: () => go.compose(did),
      oncreateevent: () => go.editEvent(did, null),
      oncreatechannel: (name: string, description: string) => actions.createChannel(did, name, description).then(() => undefined),
      onadmin: () => go.admin(did),
      onnotifications: (name: string, canManageMembers: boolean) => go.groupNotifications(did, name, canManageMembers),
      onjoin: (message?: string) => actions.joinGroup(did, message),
      onrespond: (accept: boolean) => actions.respondToInvite(did, accept),
      onleave: async () => {
        await actions.leaveGroup(did);
        back();
      },
      onwithdraw: () => actions.leaveGroup(did),
      ...locationProps,
    });
  },

  /** My notification settings for one group. */
  groupNotifications(did: string, groupName: string, canManageMembers: boolean) {
    push(GroupNotifications, {
      source: data.notifySettings('group', did),
      groupName,
      canManageMembers,
      onretry: retry,
      onchange: (settings: GroupNotifySettings) => actions.setNotifySettings('group', did, settings),
    });
  },

  /** Someone's profile. `did` may also be a handle. */
  person(did: string) {
    push(Person, {
      source: data.person(did),
      onretry: retry,
      onmessage: async (other: string) => go.chat(await actions.createChat('dm', [other], '')),
      ongroup: (g: string) => go.group(g),
      onevent: go.event,
      onpost: go.post,
      onperson: go.person,
      onlink: link,
      onsettings: go.settings,
    });
  },

  findPeople() {
    push(FindPeople, { onsearch: actions.searchPeople, onperson: go.person });
  },

  channel(id: string) {
    const groupDid = groupOfUri(id);
    push(Channel, {
      source: data.channel(id),
      onretry: retry,
      onperson: go.person,
      onlink: link,
      searchUsers: (q: string) => actions.searchUsers(q, groupDid),
      upload: uploadTo('group', groupDid),
      onsend: (draft: Parameters<typeof actions.sendChannelMessage>[1], replyTo: string | null) => actions.sendChannelMessage(id, draft, replyTo),
      onread: (seq: number) => void actions.markChannelRead(id, seq),
      onhide: actions.hide,
      onreport: reportIn(groupDid),
      ongroup: () => go.group(groupDid, 2),
      ...locationProps,
    });
  },

  event(uri: string) {
    const groupDid = groupOfUri(uri);
    const source = data.event(uri);
    push(EventScreen, {
      source,
      notify: data.notifySettings('event', uri),
      onnotify: (settings: EventNotifySettings) => actions.setNotifySettings('event', uri, settings),
      onretry: retry,
      ongroup: (g: string) => go.group(g),
      onperson: go.person,
      onlink: link,
      onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => actions.rsvp({ eventUri: uri }, status),
      onshare: async () => {
        const url = await actions.shareLink(uri);
        const value = get(source);
        shareText(value.status === 'ready' ? `${value.value.item.event.name}\n${url}` : url, 'Dog Park event');
      },
      onedit: () => {
        const value = get(source);
        if (value.status !== 'ready') return;
        const e = value.value.item.event;
        go.editEvent(groupDid, uri, {
          name: e.name,
          description: e.description,
          startsAt: e.startsAt,
          endsAt: e.endsAt,
          timezone: e.timezone,
          location: parseLocation(e.location),
          showAttendees: e.showAttendees,
          shareable: e.shareable,
          requiresApproval: e.requiresApproval,
          capacity: e.capacity,
          banner: null,
        });
      },
      onadmin: () => go.eventAdmin(uri),
      onscan: () => go.checkIn(uri),
      oncancel: async () => {
        await actions.cancelEvent(uri);
        toast('Event cancelled. Guests get a notification.');
      },
    });
  },

  editEvent(groupDid: string, uri: string | null, initial: EventDraft | null = null) {
    void present(EventEdit, {
      initial,
      onpickimage: () => pickPicture('banner'),
      onsave: async (draft: EventDraft) => {
        await actions.saveEvent(groupDid, uri, draft);
        toast(uri ? 'Event updated' : 'Event created');
      },
      onclose: () => dismiss(),
    });
  },

  eventAdmin(uri: string) {
    push(EventAdmin, {
      source: data.eventAdmin(uri),
      onretry: retry,
      ondecide: (did: string, accept: boolean) => actions.decideRsvp(uri, did, accept),
      onundo: (did: string) => actions.undoCheckIn(uri, did),
      onscan: () => go.checkIn(uri),
      onperson: go.person,
    });
  },

  /** Check-in at the door. Opened from an event, the API refuses tickets for any other event. */
  checkIn(eventUri?: string) {
    push(CheckIn, { oncheckin: (code: string) => actions.checkIn(code, eventUri), onundo: actions.undoCheckIn });
  },

  sharedEvent(token: string) {
    void present(SharedEvent, {
      source: data.sharedEvent(token),
      onretry: retry,
      onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => actions.rsvp({ shareToken: token }, status),
      ongroup: (did: string) => {
        dismiss();
        go.group(did);
      },
      onlink: link,
      onopenevent: (uri: string) => {
        dismiss();
        go.event(uri);
      },
    });
  },

  chat(id: string) {
    push(Chat, {
      source: data.chat(id),
      onretry: retry,
      onsend: (draft: Parameters<typeof actions.sendChatMessage>[1], replyTo: number | null) => actions.sendChatMessage(id, draft, replyTo),
      onsendfiles: (files: PickedFile[], text: string, replyTo: number | null) => actions.sendChatFiles(id, files, text, replyTo),
      onretrymessage: actions.retryChatMessage,
      ondiscard: actions.discardChatMessage,
      ondelete: (seq: number) => actions.deleteChatMessage(id, seq),
      onattachment: actions.openChatAttachment,
      thumbnail: actions.chatThumbnail,
      onread: (seq: number) => void actions.markChatRead(id, seq).catch(() => undefined),
      onmembers: () => go.chatMembers(id),
      onunlock: () => go.passphrase('unlock'),
      onsetup: () => go.passphrase('setup'),
      onlink: link,
      onperson: go.person,
      onacceptkey: async (did: string, publicKey: string) => {
        await actions.acceptChatKey(did, publicKey);
        toast('Key accepted. The chat key was renewed for everyone in it.');
      },
      onsafetywith: (did: string) => go.safetyNumberWith(did),
    }, 'chats');
  },

  safetyNumber(chatId: string) {
    push(SafetyNumber, { source: data.safetyNumber(chatId), onretry: retry, onaccept: actions.acceptChatKey });
  },

  safetyNumberWith(did: string) {
    push(SafetyNumber, { source: data.safetyNumberWith(did), onretry: retry, onaccept: actions.acceptChatKey });
  },

  /** A photo full screen; anything else opens in the app that handles it. */
  media(m: MediaRef) {
    actions.openMedia(m).catch((e: unknown) => toast(e instanceof Error ? e.message : 'This file could not be opened.', 'error'));
  },

  chatMembers(id: string) {
    const source = data.chat(id);
    push(ChatMembers, {
      source,
      notify: data.notifySettings('chat', id),
      onretry: retry,
      onsafety: () => go.safetyNumber(id),
      onsafetywith: (did: string) => go.safetyNumberWith(did),
      onleave: async () => {
        await actions.leaveChat(id);
        popToRoot('chats');
        toast('You left the chat');
      },
      onadd: () => void present(NewChat, {
        onsearch: actions.searchChatPeople,
        oncreate: async (_kind: 'dm' | 'group', dids: string[]) => {
          await actions.addChatMembers(id, dids);
          dismiss();
          toast('Added. They can read messages from now on.');
        },
        onclose: () => dismiss(),
      }),
      onremove: (did: string) => actions.removeChatMember(id, did),
      onmute: (muted: boolean) => actions.setChatMuted(id, muted),
      onmutefor: (mute: number | 'forever' | null) => actions.muteChat(id, mute),
      onnotify: (settings: ChatNotifySettings) => actions.setNotifySettings('chat', id, settings),
      onrename: (title: string) => actions.renameChat(id, title),
      onperson: go.person,
    });
  },

  newChat() {
    void present(NewChat, {
      onsearch: actions.searchChatPeople,
      oncreate: async (kind: 'dm' | 'group', dids: string[], title: string) => {
        const id = await actions.createChat(kind, dids, title);
        dismiss();
        go.chat(id);
      },
      onclose: () => dismiss(),
    });
  },

  passphrase(requested: 'setup' | 'unlock' | 'reset') {
    // Unlocking needs a backup; without one the only way forward is a new key.
    const state = get(e2ee);
    const mode = requested === 'unlock' && state.status === 'locked' && !state.hasBackup ? 'reset' : requested;
    void present(Passphrase, {
      mode,
      onsubmit: async (m: 'setup' | 'unlock' | 'reset', p: string, onProgress: (f: number) => void) => {
        if (m === 'setup') await actions.setUpEncryption(p, onProgress);
        else if (m === 'unlock') await actions.unlockEncryption(p, onProgress);
        else await actions.resetEncryption(p, onProgress);
        toast(m === 'unlock' ? 'Chats unlocked' : 'Encrypted chat is ready');
      },
      onclose: () => dismiss(),
    });
  },

  compose(groupDid = '') {
    void present(Composer, {
      targets: data.composeTargets(),
      groupDid,
      onretry: retry,
      searchUsers: actions.searchUsers,
      upload: (file: PickedFile, g: string, onProgress: (p: UploadProgress) => void) => actions.uploadMedia(file, { kind: 'group', id: g }, onProgress),
      previewLink: actions.previewLink,
      onpost: async (g: string, draft: Parameters<typeof actions.createPost>[1], poll?: { options: string[] }) => {
        await actions.createPost(g, draft, poll);
        toast('Posted');
      },
      onclose: () => dismiss(),
      ...locationProps,
    });
  },

  createGroup() {
    void present(CreateGroup, {
      oncheckaddress: actions.checkGroupAddress,
      onpickimage: pickPicture,
      oncreate: async (draft: Parameters<typeof actions.createGroup>[0]) => {
        const did = await actions.createGroup(draft);
        dismiss();
        toast(`${draft.name} is ready`);
        go.group(did);
      },
      onclose: () => dismiss(),
    });
  },

  admin(did: string) {
    push(GroupAdmin, { source: data.groupAdmin(did), onretry: retry, onopen: (page: AdminPage) => go.adminPage(did, page) });
  },

  adminPage(did: string, page: AdminPage) {
    const source = data.groupAdmin(did);
    const base = { source, onretry: retry };
    switch (page) {
      case 'settings':
        return push(AdminSettings, {
          ...base,
          onsave: (patch: Parameters<typeof actions.updateGroup>[1]) => actions.updateGroup(did, patch),
          onlocate: actions.locateDevice,
          onopensettings: actions.openAppSettings,
        });
      case 'roles':
        return push(Roles, {
          ...base,
          onedit: (role: RoleRow | null) => {
            const v = get(source);
            void present(RoleEdit, {
              role,
              roles: v.status === 'ready' ? v.value.roles : [],
              onsave: async (draft: Parameters<typeof actions.saveRole>[1]) => {
                await actions.saveRole(did, draft);
                toast(draft.roleId ? 'Role saved' : 'Role created');
              },
              ondelete: (roleId: string) => actions.deleteRole(did, roleId),
              onclose: () => dismiss(),
            });
          },
        });
      case 'members':
        return push(AdminMembers, {
          ...base,
          onsetroles: (member: string, roles: string[]) => actions.setMemberRoles(did, member, roles),
          onremove: (member: string) => actions.removeMember(did, member),
        });
      case 'requests':
        return push(JoinRequests, { ...base, ondecide: (member: string, ok: boolean) => actions.decideJoinRequest(did, member, ok), onperson: go.person });
      case 'invites':
        return push(Invites, {
          ...base,
          onsearch: (q: string) => actions.searchUsers(q),
          oninvite: (member: string) => actions.invite(did, member),
          oncancel: (member: string) => actions.cancelInvite(did, member),
        });
      case 'moderation':
        return push(ModQueue, { ...base, onhide: actions.hide, onresolve: (subject: string) => actions.resolveReport(did, subject), onperson: go.person });
    }
  },

  settings() {
    push(Settings, {
      source: data.settings(),
      onretry: retry,
      onsaveprofile: actions.updateProfile,
      onchangeavatar: async () => {
        const image = await pickPicture('round');
        if (image) await actions.updateProfile({ avatar: image });
      },
      ...locationProps,
      onforgetlocation: actions.forgetLocation,
      onpush: actions.requestPush,
      onsetupe2ee: () => go.passphrase('setup'),
      onunlocke2ee: () => go.passphrase('unlock'),
      ontheme: (t: Parameters<typeof actions.setTheme>[0]) => void actions.setTheme(t),
      onsignout: actions.signOut,
      onsignouteverywhere: actions.signOutEverywhere,
    }, 'home');
  },

  /**
   * Opens whatever a deep link or a notification points at. From outside the app (a push tap, a
   * link) it first switches to the tab the screen belongs to; from the Notifications list it opens
   * on top of that list, so back returns to it.
   */
  target(t: AppTarget, switchTab = true) {
    const tab = (name: TabName) => switchTab && selectTab(name);
    switch (t.screen) {
      case 'sharedEvent': return go.sharedEvent(t.token);
      case 'post': tab('home'); return go.post(t.uri);
      case 'event': tab('events'); return go.event(t.uri);
      case 'channel': tab('home'); return go.channel(t.id);
      case 'chat': return go.chat(t.id);
      case 'group': tab('groups'); return go.group(t.did);
      case 'joinRequests': tab('groups'); return go.adminPage(t.groupDid, 'requests');
      case 'invites': popToRoot('groups'); return selectTab('groups');
      case 'notifications': return selectTab('notifications');
      case 'auth':
      case 'dev':
        return;
    }
  },
};

setImageViewer((src, title) => void present(ImageViewer, { src, title, onclose: () => dismiss() }));
setMediaOpener(go.media);

/** Props for the five tab roots. */
export const tabRoots = {
  home: () => ({
    source: data.home(),
    onretry: retry,
    onpost: go.post,
    onvote: actions.vote,
    ongroup: (did: string) => go.group(did),
    onperson: go.person,
    onlink: link,
    onevent: go.event,
    onchat: go.chat,
    onchannel: go.channel,
    onsettings: go.settings,
    onfindpeople: go.findPeople,
    oncompose: () => go.compose(),
    oninvites: () => selectTab('groups'),
    onfindgroups: () => selectTab('groups'),
    onallevents: () => selectTab('events'),
    onallchats: () => selectTab('chats'),
  }),
  groups: () => ({
    source: data.groups(),
    onretry: retry,
    onsearch: actions.searchGroups,
    ongroup: (did: string) => go.group(did),
    oncreate: go.createGroup,
    onrespond: actions.respondToInvite,
  }),
  chats: () => ({
    source: data.chats(),
    onretry: retry,
    onchat: go.chat,
    onnew: go.newChat,
    onsetup: () => go.passphrase('setup'),
    onunlock: () => go.passphrase('unlock'),
  }),
  events: () => ({
    source: data.events(),
    onretry: retry,
    onevent: go.event,
    onfindgroups: () => selectTab('groups'),
    onscan: () => go.checkIn(),
  }),
  notifications: () => ({
    source: data.notifications(),
    onretry: retry,
    onopen: (n: NotificationItem) => {
      const t = targetForNotification({ kind: n.notification.kind, subjectUri: n.notification.subjectUri, groupDid: n.notification.groupDid, postUri: n.notification.postUri });
      if (t.screen !== 'notifications') go.target(t, false);
    },
    onreadall: (id: bigint) => void actions.markNotificationsRead(id),
  }),
};

export const tabScreens = { home: Home, groups: Groups, chats: Chats, events: Events, notifications: Notifications } as const;
