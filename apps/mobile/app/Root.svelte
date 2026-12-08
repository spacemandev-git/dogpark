<!--
  Chooses between signing in, onboarding and the app, from the session. Also routes app links and
  push taps: a link that arrives before the person is signed in waits until they are.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import MainTabs from './MainTabs.svelte';
  import Welcome from './screens/auth/Welcome.svelte';
  import Onboarding from './screens/auth/Onboarding.svelte';
  import { data, actions } from './data/index.ts';
  import { onAppUrl } from './lib/native/app-links.ts';
  import { completeAuthSession } from './lib/native/auth-browser';
  import { initPush } from './lib/native/push.ts';
  import { parseAppUrl, parsePushPath, targetForNotification, type AppTarget, type PushData } from './lib/links.ts';
  import { go } from './nav/routes.ts';
  import { handleDevLink } from './nav/dev-links.ts';
  import { toast } from './ui/toast.ts';

  const session = data.session;
  let waiting: AppTarget | null = null;

  const badges = data.badges;

  /** Where a push leads: the API sends a website path; group paths name the group by handle. */
  async function pushTarget(payload: PushData): Promise<AppTarget> {
    if (!payload.url) return targetForNotification(payload);
    const p = parsePushPath(payload.url);
    if (!('groupHandle' in p)) return p.target;
    const did = await actions.resolveGroup(p.groupHandle).catch(() => null);
    return did ? p.target(did) : { screen: 'notifications' };
  }

  const openPush = (payload: PushData) => void pushTarget(payload).then(route);

  function route(t: AppTarget) {
    if (t.screen === 'dev') return handleDevLink(t.path, t.query);
    if (t.screen === 'auth') return; // Only meaningful to a sign-in in progress, which took it above.
    if ($session.status !== 'signedIn') {
      waiting = t;
      return;
    }
    go.target(t);
  }

  // Opens a link that arrived while signed out once the tabs exist.
  $effect(() => {
    if ($session.status === 'signedIn' && waiting) {
      const t = waiting;
      waiting = null;
      setTimeout(() => go.target(t), 300);
    }
  });

  onMount(() => {
    const off = onAppUrl((url) => {
      // A sign-in callback resolves the browser session that is waiting for it.
      if (completeAuthSession(url)) return;
      // The app was restarted while the sign-in page was open: finish that sign-in here.
      if (/^dogpark:\/\/auth\b/i.test(url)) {
        void actions.completeSignIn(url).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Sign-in did not finish. Please try again.', 'error'));
        return;
      }
      const t = parseAppUrl(url, __DEV__);
      if (t) route(t);
    });
    void initPush({
      onToken: (token, platform) => void actions.registerPushDevice(token, platform).catch(() => undefined),
      onForeground: (title, _body, payload) => toast(title, 'info', { label: 'Open', ontap: () => openPush(payload) }),
      onTap: openPush,
    }).catch(() => undefined);
    return off;
  });
</script>

<gridLayout class="page">
  {#if $session.status === 'signedIn'}
    <MainTabs badges={$badges} />
  {:else if $session.status === 'onboarding'}
    <frame id="auth">
      <Onboarding initialName={$session.me.displayName} needsProfile={$session.needsProfile} onprofile={actions.completeOnboarding} onlocate={actions.locateDevice} onopensettings={actions.openAppSettings}
        onpassphrase={actions.setUpEncryption} onlater={() => void actions.skipEncryptionSetup()} />
    </frame>
  {:else if $session.status === 'signedOut'}
    <frame id="auth">
      <Welcome oncreate={actions.createAccount} onsignin={actions.signInWithHandle} ondev={__DEV__ ? actions.signInDev : undefined} lastError={$session.error} />
    </frame>
  {:else}
    <activityIndicator busy={true} verticalAlignment="middle" />
  {/if}
</gridLayout>
