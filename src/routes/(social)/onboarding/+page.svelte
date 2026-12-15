<!--
  First-run setup: name and, if the person shares it, location (`completeOnboarding`), then encrypted chat, whose key is
  locked with the recovery passphrase (scrypt, a few seconds, with progress). The chat step can be
  put off; it is also offered again in Settings and on the Chats screen.
-->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import Splash from '#lib/social/components/Splash.svelte';
  import { social } from '#lib/social/data/client.ts';
  import { session } from '#lib/social/data/session.svelte.ts';
  import { messageOf } from '#lib/social/errors.ts';
  import { HOME_PATH } from '#lib/social/paths.ts';
  import OnboardingScreen from '#lib/social/screens/OnboardingScreen.svelte';

  const step = $derived(page.url.searchParams.get('step') === 'chat' ? 'chat' : 'profile');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let progress = $state<number | null>(null);

  // Someone already onboarded who opens the first step goes on to the app.
  $effect(() => {
    if (session.me?.onboarded && step === 'profile' && !saving) void goto(HOME_PATH, { replace: true });
  });

  async function run(work: () => Promise<unknown>, next: string) {
    saving = true;
    error = null;
    try {
      await work();
      await goto(next);
    } catch (err) {
      error = messageOf(err);
    } finally {
      saving = false;
      progress = null;
    }
  }
</script>

<svelte:head><title>{titled('Welcome')}</title></svelte:head>
{#if session.me}
  {#key step}
    <OnboardingScreen
      {step}
      handle={session.me.handle}
      name={session.me.displayName}
      avatarUrl={session.me.avatarUrl}
      {saving}
      {error}
      {progress}
      checkPassphrase={(p) => social.e2ee.checkPassphrase(p)}
      onprofile={(profile) => run(() => social.session.completeOnboarding(profile), session.me?.e2ee.publicKey ? HOME_PATH : '/onboarding?step=chat')}
      onpassphrase={(passphrase) => {
        progress = 0;
        void run(() => social.e2ee.setup(passphrase, (f) => (progress = f)), HOME_PATH);
      }}
      onskipchat={() => goto(HOME_PATH)}
    />
  {/key}
{:else}
  <Splash />
{/if}
