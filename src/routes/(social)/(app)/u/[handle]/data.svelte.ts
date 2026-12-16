// Data seam for someone's profile page: GET /api/users/:did/profile, the viewer's own groups (to say
// which they share), and starting a direct chat when both sides have encrypted chat set up, by the
// button or by a link from their member page (`?message`). With `home`, a member of a group elsewhere,
// read at that group's home, which knows them; chats stay in a person's own app, so none starts there.
import { goto, replaceState } from '$app/navigation';
import { isApiError } from '@dogpark/client';
import type { PublicProfile, ViewerGroupStatus } from '@dogpark/shared';
import { social as ownClient, live } from '#lib/social/data/client.ts';
import { remoteClient } from '#lib/social/data/remote.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { chatPath, profilePath } from '#lib/social/paths.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';
import { e2ee } from '../../chats/data.svelte.ts';

export function profileData(handle: string, home: string | null = null) {
  const social = home ? remoteClient(home) : ownClient;
  const mine = live(social.groups.mine);
  const requests = live(social.groups.myJoinRequests);
  const invites = live(social.groups.invites);
  const state = $state({
    profile: null as PublicProfile | null,
    status: 'loading' as 'loading' | 'ready' | 'notFound' | 'error',
    error: null as string | null,
    hasKey: false,
    /** Whether `hasKey` has been looked up (always, once loaded, for my own profile). */
    keyKnown: false,
    messaging: false,
  });

  async function load() {
    state.status = 'loading';
    state.error = null;
    try {
      const profile = await social.profiles.get(handle);
      // A page of their home's own site would be a path of this one.
      state.profile = home ? { ...profile, memberPage: null } : profile;
      state.status = 'ready';
      // The profile carries no chat key; the person's public row does.
      if (!home && profile.user.did !== session.me?.did) {
        const rows = await social.people.fetch([profile.user.did]).catch(() => null);
        state.hasKey = !!rows?.get(profile.user.did)?.e2eePublicKey;
      }
      state.keyKnown = true;
    } catch (error) {
      if (isApiError(error, 'NotFound')) state.status = 'notFound';
      else {
        state.status = 'error';
        state.error = messageOf(error, "This profile couldn't be loaded. Check your connection and try again.");
      }
    }
  }
  void load();

  return {
    handle,
    get profile() {
      return state.profile;
    },
    get status() {
      return state.status;
    },
    get error() {
      return state.error;
    },
    get isMe() {
      return !!state.profile && state.profile.user.did === session.me?.did;
    },
    statusOf(did: string): ViewerGroupStatus {
      if (mine.current.data.some((g) => g.group.did === did)) return 'member';
      if (requests.current.data.some((r) => r.groupDid === did)) return 'pending';
      if (invites.current.data.some((i) => i.groupDid === did)) return 'invited';
      return 'none';
    },
    get canMessage() {
      return state.hasKey && state.profile?.user.did !== session.me?.did;
    },
    get messaging() {
      return state.messaging;
    },
    /** Loaded far enough to act on a `?message` link: the profile and whether they have a chat key. */
    get readyToMessage() {
      return state.status === 'ready' && state.keyKnown;
    },
    /**
     * Arrived from "Message" on their member page: does what the Message button does when one can
     * be started, and otherwise says why on the profile. Either way the link's `?message` goes, so a reload does
     * not try again.
     */
    startChatFromLink() {
      const profile = state.profile;
      if (!profile || profile.user.did === session.me?.did) return;
      replaceState(profilePath(profile.user.handle, home), {});
      if (state.hasKey) return void this.onmessage();
      const name = profile.user.displayName || `@${profile.user.handle}`;
      toasts.show(`${name} hasn't set up encrypted chat yet, so you can't message them until they do.`, 'info', 8000);
    },
    async onmessage() {
      const other = state.profile?.user.did;
      if (!other || state.messaging) return;
      // Without a key on this device a chat can't be opened; send them to set it up or unlock first.
      if (e2ee.keyState === 'notSetUp') return void goto('/onboarding?step=chat');
      if (e2ee.keyState === 'locked') return void goto('/chats/unlock');
      state.messaging = true;
      try {
        await goto(chatPath(await ownClient.chats.openDm(other)));
      } catch (error) {
        toasts.show(messageOf(error), 'danger');
      } finally {
        state.messaging = false;
      }
    },
    get now() {
      return clock.now;
    },
    onretry: () => void load(),
  };
}
