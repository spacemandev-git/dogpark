<!--
  First-run setup: name and, if the person shares it, location (`completeOnboarding`), then encrypted chat, whose key is
  locked with the recovery passphrase (scrypt, a few seconds, with progress). The chat step can be
  put off; it is also offered again in Settings and on the Chats screen.
-->
<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import Splash from '#lib/components/Splash.svelte';
  import { dp } from '#lib/data/client.ts';
  import { session } from '#lib/data/session.svelte.ts';
  import { messageOf } from '#lib/errors.ts';
  import OnboardingScreen from '#lib/screens/OnboardingScreen.svelte';

  const step = $derived(page.url.searchParams.get('step') === 'chat' ? 'chat' : 'profile');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let progress = $state<number | null>(null);

  // Someone already onboarded who opens the first step goes on to the app.
  $effect(() => {
    if (session.me?.onboarded && step === 'profile' && !saving) void goto('/', { replace: true });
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

<svelte:head><title>Welcome · Dog Park</title></svelte:head>
{#if session.me}
  {#key step}
    <OnboardingScreen
      {step}
      handle={session.me.handle}
      initialName={session.me.displayName}
      {saving}
      {error}
      {progress}
      checkPassphrase={(p) => dp.e2ee.checkPassphrase(p)}
      onprofile={(profile) => run(() => dp.session.completeOnboarding(profile), session.me?.e2ee.publicKey ? '/' : '/onboarding?step=chat')}
      onpassphrase={(passphrase) => {
        progress = 0;
        void run(() => dp.e2ee.setup(passphrase, (f) => (progress = f)), '/');
      }}
      onskipchat={() => goto('/')}
    />
  {/key}
{:else}
  <Splash />
{/if}
