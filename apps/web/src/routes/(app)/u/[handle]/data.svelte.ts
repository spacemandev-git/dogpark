// Data seam for someone's profile page: GET /api/users/:did/profile, the viewer's own groups (to say
// which they share), and starting a direct chat when both sides have encrypted chat set up.
import { goto } from '$app/navigation';
import { isApiError } from '@dogpark/client-core';
import type { PublicProfile, ViewerGroupStatus } from '@dogpark/shared';
import { dp, live } from '#lib/data/client.ts';
import { clock } from '#lib/data/clock.svelte.ts';
import { session } from '#lib/data/session.svelte.ts';
import { messageOf } from '#lib/errors.ts';
import { chatPath } from '#lib/paths.ts';
import { toasts } from '#lib/ui/toast.svelte.ts';
import { e2ee } from '../../chats/data.svelte.ts';

export function profileData(handle: string) {
  const mine = live(dp.groups.mine);
  const requests = live(dp.groups.myJoinRequests);
  const invites = live(dp.groups.invites);
  const state = $state({
    profile: null as PublicProfile | null,
    status: 'loading' as 'loading' | 'ready' | 'notFound' | 'error',
    error: null as string | null,
    hasKey: false,
    messaging: false,
  });

  async function load() {
    state.status = 'loading';
    state.error = null;
    try {
      const profile = await dp.profiles.get(handle);
      state.profile = profile;
      state.status = 'ready';
      // The profile carries no chat key; the person's public row does.
      if (profile.user.did !== session.me?.did) {
        const rows = await dp.people.fetch([profile.user.did]).catch(() => null);
        state.hasKey = !!rows?.get(profile.user.did)?.e2eePublicKey;
      }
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
    async onmessage() {
      const other = state.profile?.user.did;
      if (!other || state.messaging) return;
      // Without a key on this device a chat can't be opened; send them to set it up or unlock first.
      if (e2ee.keyState === 'notSetUp') return void goto('/onboarding?step=chat');
      if (e2ee.keyState === 'locked') return void goto('/chats/unlock');
      state.messaging = true;
      try {
        await goto(chatPath(await dp.chats.openDm(other)));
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
