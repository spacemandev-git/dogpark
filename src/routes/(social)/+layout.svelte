<!--
  The social space's own layout, inside the site's root layout (which draws the site's nav above
  it, and no footer). Wraps every social page in `.social-app`, the root the social styles and
  theme are scoped to, so none of them reaches the site's own pages or its nav; starts the social
  client; provides the location kit screens use to ask for the device's location; and keeps people
  on pages they may see:
  - a session that has ended goes to the site's /login and comes back here (the server layout does
    the same for a first visit);
  - someone who has not finished onboarding goes to /onboarding, and back afterwards;
  - a member whose account cannot use groups yet sees why (`AccessBlockedScreen`) instead of the page;
  - when the social API gives no answer (offline, or the community did not start), everyone sees
    `UnavailableScreen` instead, and the layout keeps trying again (`reconnector`).
-->
<script lang="ts">
	import '#lib/social/styles/base.css';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import type { LayoutProps } from './$types';
	import { startClient } from '#lib/social/data/client.ts';
	import { locationKit } from '#lib/social/data/location.ts';
	import { provideLocation } from '#lib/social/location.ts';
	import { pwa } from '#lib/social/data/pwa.svelte.ts';
	import { reconnector } from '#lib/social/data/reconnect.svelte.ts';
	import { gateRedirect, isLeaving, rememberReturn, session, takeReturn } from '#lib/social/data/session.svelte.ts';
	import { isPublicSocialPath, WELCOME_PATH } from '#lib/social/paths.ts';
	import AccessBlockedScreen from '#lib/social/screens/AccessBlockedScreen.svelte';
	import UnavailableScreen from '#lib/social/screens/UnavailableScreen.svelte';
	import { SOCIAL_ROOT } from '#lib/social/theme/tokens.ts';
	import { theme } from '#lib/social/theme/preference.svelte.ts';
	import Toaster from '#lib/social/ui/Toaster.svelte';

	let { children }: LayoutProps = $props();
	provideLocation(locationKit);

	const path = $derived(page.url.pathname);
	const blocked = $derived(isPublicSocialPath(path) ? null : session.blocked);
	// The fixture gallery needs no API, so it stays open whatever the session.
	const unavailable = $derived(path.startsWith('/dev/') ? null : session.unavailable);
	const isUnavailable = $derived(unavailable !== null);
	const reconnect = reconnector();

	onMount(() => {
		// The public front page is the server's alone, and the server already knows nobody is
		// signed in there: asking the API (and being told 401) would add nothing.
		if (path === WELCOME_PATH && !page.data.user) return;
		void pwa.online().then(startClient);
	});

	// A boolean, so a failed try (a new message) does not start the waiting over.
	$effect(() => {
		if (isUnavailable) return untrack(() => reconnect.start());
	});

	$effect(() => {
		const search = page.url.search;
		const target = gateRedirect(session.state, path, search);
		if (isLeaving()) return;
		if (target) {
			// Back to this page once onboarding is done. Signing in carries its own `returnTo`.
			if (target === '/onboarding' && path !== '/onboarding') rememberReturn(`${path}${search}`);
			void goto(target, { replace: true });
			return;
		}
		if (session.me?.onboarded && path !== '/onboarding') {
			const back = takeReturn();
			if (back && back !== `${path}${search}`) void goto(back, { replace: true });
		}
	});
</script>

<div class={SOCIAL_ROOT} data-theme={theme.resolved}>
	{#if unavailable !== null}
		<UnavailableScreen message={unavailable} trying={reconnect.trying} retryIn={reconnect.retryIn} onretry={reconnect.retry} />
	{:else if blocked}
		<AccessBlockedScreen reason={blocked} returnTo={`${path}${page.url.search}`} />
	{:else}
		{@render children()}
	{/if}
	<Toaster />
</div>
