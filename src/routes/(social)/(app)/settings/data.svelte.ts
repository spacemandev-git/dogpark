// Data for settings: location, installing the app, push on this device, chat passphrase, theme,
// sign out, and sign out of every device. The profile itself is edited at the site's /profile.
import { communityName, currentCommunity } from '#lib/social/community.svelte.ts';
import { act } from '#lib/social/data/act.ts';
import { social } from '#lib/social/data/client.ts';
import { holdGate, leaveFor, session, stayAfterAll } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { pwa } from '#lib/social/data/pwa.svelte.ts';
import { locationProblem } from '#lib/social/location.ts';
import { theme } from '#lib/social/theme/preference.svelte.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';
import { e2ee } from '../chats/data.svelte.ts';

type PushState = 'unsupported' | 'unavailable' | 'install' | 'denied' | 'off' | 'on';

const supported = () => typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;

export function settingsData() {
  const state = $state({
    // Safari on iPhone and iPad has no push outside a Home Screen app, so there it means "install first".
    push: (supported() ? 'off' : pwa.install === 'ios' ? 'install' : 'unsupported') as PushState,
    pushBusy: false,
    locationBusy: null as 'update' | 'forget' | null,
    locationError: null as string | null,
    passphraseError: null as string | null,
    passphraseProgress: null as number | null,
    signingOut: false,
    signingOutEverywhere: false,
    signOutEverywhereError: null as string | null,
  });

  // What push can do here: the server may have no key, the person may have blocked it, or this
  // device may already be registered. Not asked on a community's own domain, where push is not set.
  if (supported() && !currentCommunity()?.elsewhere) {
    void (async () => {
      try {
        const { vapidPublicKey } = await social.session.api.call('GET /api/push/config');
        if (!vapidPublicKey) state.push = 'unavailable';
        else if (Notification.permission === 'denied') state.push = 'denied';
        else state.push = (await social.push.isRegistered()) && Notification.permission === 'granted' ? 'on' : 'off';
      } catch {
        state.push = 'unavailable';
      }
    })();
  }

  return {
    get viewer() {
      return session.viewer!;
    },
    get push() {
      return state.push;
    },
    get install() {
      return pwa.install;
    },
    async oninstall() {
      if (await pwa.promptInstall()) toasts.show(`${communityName()} is installed. You’ll find it with your other apps.`, 'success');
    },
    get pushBusy() {
      return state.pushBusy;
    },
    get locationBusy() {
      return state.locationBusy;
    },
    get locationError() {
      return state.locationError;
    },
    get keyState() {
      return e2ee.keyState;
    },
    get passphraseError() {
      return state.passphraseError;
    },
    get passphraseProgress() {
      return state.passphraseProgress;
    },
    get signingOut() {
      return state.signingOut;
    },
    get signingOutEverywhere() {
      return state.signingOutEverywhere;
    },
    get signOutEverywhereError() {
      return state.signOutEverywhereError;
    },
    checkPassphrase: (p: string) => social.e2ee.checkPassphrase(p),
    async onupdatelocation() {
      state.locationBusy = 'update';
      state.locationError = null;
      try {
        const outcome = await social.session.shareLocation();
        state.locationError = locationProblem(outcome);
        if (outcome === 'shared') toasts.show('Location updated.', 'success');
      } catch (error) {
        state.locationError = messageOf(error);
      } finally {
        state.locationBusy = null;
      }
    },
    async onforgetlocation() {
      state.locationBusy = 'forget';
      state.locationError = null;
      try {
        await social.session.forgetLocation();
        toasts.show('Location forgotten. Groups with an area now treat you as outside it.', 'success');
      } catch (error) {
        state.locationError = messageOf(error);
      } finally {
        state.locationBusy = null;
      }
    },
    async onpush(on: boolean) {
      state.pushBusy = true;
      try {
        if (on) {
          const done = await social.push.register();
          state.push = done ? 'on' : Notification.permission === 'denied' ? 'denied' : 'off';
          if (done) toasts.show('Push notifications are on for this browser.', 'success');
        } else {
          await social.push.unregister();
          state.push = 'off';
        }
      } catch (error) {
        toasts.show(messageOf(error), 'danger', 7000);
      } finally {
        state.pushBusy = false;
      }
    },
    async onchangepassphrase(current: string, next: string): Promise<boolean> {
      state.passphraseError = null;
      state.passphraseProgress = 0;
      try {
        await social.e2ee.changePassphrase(current, next, (f) => (state.passphraseProgress = f));
        toasts.show('Recovery passphrase changed.', 'success');
        return true;
      } catch (error) {
        state.passphraseError = messageOf(error);
        return false;
      } finally {
        state.passphraseProgress = null;
      }
    },
    ontheme: (choice: typeof theme.choice) => theme.set(choice),
    async onsignout(options: { forgetChatKey: boolean }) {
      state.signingOut = true;
      // This device's push registration and (if asked) chat key go first, while the session works.
      // The client posts the site's /logout itself; a full load of the front page then shows the
      // site signed out (its layout data is not reloaded by a client-side navigation).
      holdGate();
      try {
        await act(() => social.signOut(options));
      } finally {
        leaveFor('/welcome');
      }
    },
    async onsignouteverywhere(options: { forgetChatKey: boolean }) {
      state.signingOutEverywhere = true;
      state.signOutEverywhereError = null;
      holdGate();
      try {
        // Stops this browser's pushes, signs every device out, and only then removes the chat
        // key: a failure leaves the person signed in with their key where it was.
        await social.signOutEverywhere(options);
      } catch (error) {
        stayAfterAll();
        state.signOutEverywhereError = messageOf(error);
        state.signingOutEverywhere = false;
        // The push registration went first, while the session that made it still worked.
        if (state.push === 'on') state.push = 'off';
        return;
      }
      // Every session has ended, this browser's cookie with them (the client posted the site's
      // /logout/everywhere); land on the site's front page.
      leaveFor('/welcome');
    },
  };
}
