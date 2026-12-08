<!--
  Root layout: installs fonts, the generated theme and global styles, and the toast region; starts
  the Dog Park client and keeps people on pages they may see (signed out → /welcome, not onboarded
  → /onboarding). A sign-in failure comes back as `/?authError=<message>`; it is kept for the
  welcome page to show and removed from the address bar. Provides the location kit screens use to
  ask for the device's location. Starts the installed-app support (service worker, install prompt).
-->
<script lang="ts">
  import '@fontsource-variable/nunito';
  import '#lib/styles/base.css';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import type { LayoutProps } from './$types';
  import { startClient } from '#lib/data/client.ts';
  import { locationKit } from '#lib/data/location.ts';
  import { provideLocation } from '#lib/location.ts';
  import { pwa, startPwa } from '#lib/data/pwa.svelte.ts';
  import { gateRedirect, rememberReturn, session, takeReturn } from '#lib/data/session.svelte.ts';
  import { theme } from '#lib/theme/preference.svelte.ts';
  import Toaster from '#lib/ui/Toaster.svelte';

  let { children }: LayoutProps = $props();
  theme.install();
  provideLocation(locationKit);
  // Before anything else: the browser offers its install prompt once, early in the page's life.
  startPwa();

  onMount(() => {
    const error = page.url.searchParams.get('authError');
    if (error) {
      session.authError = error;
      const clean = new URL(page.url.href);
      clean.searchParams.delete('authError');
      void goto(`${clean.pathname}${clean.search}${clean.hash}`, { replace: true });
    }
    void pwa.online().then(startClient);
  });

  $effect(() => {
    const path = page.url.pathname;
    const target = gateRedirect(session.state, path);
    if (target) {
      // Send them back here once they are in, unless "here" is just the front door.
      if ((target === '/welcome' || target === '/onboarding') && !['/', '/welcome', '/onboarding'].includes(path)) rememberReturn(`${path}${page.url.search}`);
      void goto(target, { replace: true });
      return;
    }
    if (session.me?.onboarded && path !== '/onboarding') {
      const back = takeReturn();
      if (back && back !== `${path}${page.url.search}`) void goto(back, { replace: true });
    }
  });
</script>

{@render children()}
<Toaster />
