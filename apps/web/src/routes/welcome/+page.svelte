<!-- Signed-out landing page. Signing in and creating an account both go through the API's sign-in page. -->
<script lang="ts">
  import Splash from '#lib/components/Splash.svelte';
  import { dp } from '#lib/data/client.ts';
  import { session } from '#lib/data/session.svelte.ts';
  import LandingScreen from '#lib/screens/LandingScreen.svelte';

  // Constant-false in a production build, so the bundler drops the import and the component.
  const devSignIn = import.meta.env.DEV ? import('./DevSignIn.svelte') : null;
  let signingIn = $state(false);
</script>

<svelte:head><title>Dog Park: groups for the people around you</title></svelte:head>
{#if session.state.status === 'signedOut'}
  <LandingScreen
    createAccountHref={dp.session.loginUrl({ mode: 'signup' })}
    {signingIn}
    signInError={session.authError}
    onsignin={(handle) => {
      signingIn = true;
      session.authError = null;
      void dp.session.signIn(handle);
    }}
  >
    {#if devSignIn}
      {#await devSignIn then module}<module.default />{/await}
    {/if}
  </LandingScreen>
{:else}
  <Splash />
{/if}
