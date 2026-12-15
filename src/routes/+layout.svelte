<!--
  The frame around every page: the site's styles, the nav, and the installable app's layer. The
  community app's pages (the `(social)` route group) bring their own shell and `main`; everything
  else is wrapped in a `main` here. The installed app's push hooks start here, on every page.
-->
<script lang="ts">
	import '#lib/components/site/site.css';

	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import SiteNav from '#lib/components/site/SiteNav.svelte';
	import PwaLayer from '#lib/components/pwa/PwaLayer.svelte';
	import { startPwa } from '#lib/social/data/pwa.svelte.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	/** A community app page that rendered: it has its own shell under the nav. */
	const inSocial = $derived(data.socialEnabled && !page.error && (page.route.id?.startsWith('/(social)') ?? false));

	onMount(() => {
		if (data.socialEnabled) startPwa();
	});
</script>

<a class="skip-link" href="#main">Skip to content</a>

<SiteNav user={data.user} site={data.site} social={data.socialEnabled} />

{#if inSocial}
	{@render children()}
{:else}
	<main id="main">
		{@render children()}
	</main>
{/if}

<PwaLayer social={inSocial} />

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
