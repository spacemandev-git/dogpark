<!--
  The frame around every page. On the platform's host: the platform's nav and a `main`. On a
  community's host there is no site nav at all: the community app (the `(social)` routes) brings
  its own shell and header, with the community's name and icon, and the few pages outside it
  (sign-in, errors, offline) get a bar with the community's name and icon. The installed app's push hooks start here.
-->
<script lang="ts">
	import '#lib/components/site/site.css';

	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import Nav from '#lib/platform/Nav.svelte';
	import PwaLayer from '#lib/components/pwa/PwaLayer.svelte';
	import { reportLook } from '#lib/components/pwa/look.ts';
	import CommunityBar from '#lib/social/shell/CommunityBar.svelte';
	import { startPwa } from '#lib/social/data/pwa.svelte.ts';
	import { paletteFor } from '@dogpark/shared/theme';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const community = $derived(data.site.kind === 'community' ? data.site : null);
	/** A community app page that rendered: it has its own shell. */
	const inSocial = $derived(community !== null && data.socialEnabled && !page.error && (page.route.id?.startsWith('/(social)') ?? false));
	const chrome = $derived(paletteFor(community?.accent ?? '', 'light').bg);

	onMount(() => {
		if (data.socialEnabled && community) startPwa();
	});

	// Again whenever the look changes while the page is open.
	$effect(() => {
		reportLook(community ? { name: community.name, accent: community.accent, iconVersion: community.iconVersion } : { name: data.site.name });
	});
</script>

<svelte:head>
	<meta name="theme-color" content={chrome} />
	<meta name="apple-mobile-web-app-title" content={data.site.name} />
</svelte:head>

{#if inSocial}
	{@render children()}
{:else if community}
	<a class="skip-link" href="#main">Skip to content</a>
	<CommunityBar site={community} />
	<main id="main">
		{@render children()}
	</main>
{:else}
	<a class="skip-link" href="#main">Skip to content</a>
	<Nav user={data.user} siteName={data.site.name} />
	<main id="main">
		{@render children()}
	</main>
{/if}

<PwaLayer social={inSocial} name={data.site.name} />

<style>
	.skip-link {
		position: fixed;
		top: 8px;
		left: 8px;
		z-index: 2000;
		padding: 10px 16px;
		border-radius: 8px;
		background: var(--surface);
		color: var(--ink);
		transform: translateY(-200%);
	}

	.skip-link:focus-visible {
		transform: none;
	}
</style>
