<!--
  What the installed app shows when there is no connection and the page asked for was never saved
  on this device. Rendered per host (the community's name, icon and colors come from the root
  layout and `/theme.css`), and the service worker stores it when it installs, so it holds nothing
  about whoever is signed in: the root layout hands this route no user. The worker sends people
  here with `?from=<path>`, read in the browser because the stored copy has no query string.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { online } from 'svelte/reactivity/window';

	const name = $derived(page.data.site?.name ?? '');
	const home = $derived(page.data.site?.kind === 'community' ? '/home' : '/');

	/** The page they were trying to open, if it is a path on this site. */
	let from = $state<string | null>(null);

	onMount(() => {
		const requested = new URLSearchParams(location.search).get('from');
		// Only a path here: never `//other.site` or a full URL.
		if (requested && requested.startsWith('/') && !requested.startsWith('//')) from = requested;
	});

	const retryHref = $derived(from ?? home);
	const isOnline = $derived(online.current !== false);
</script>

<svelte:head>
	<title>{name ? `Offline · ${name}` : 'Offline'}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="offline stack">
	<h1>You’re offline</h1>
	<p>
		{#if from}
			<span class="path">{from}</span> hasn’t been saved on this device yet, so it can’t open without a connection.
		{:else}
			This page hasn’t been saved on this device yet, so it can’t open without a connection.
		{/if}
	</p>
	<p class="muted">Pages of {name} you opened before still open. Everything you post or change needs a connection.</p>

	<p class="status" role="status">
		<span class={['dot', { on: isOnline }]} aria-hidden="true"></span>
		{isOnline ? 'You seem to be back online. Try again.' : 'Waiting for a connection.'}
	</p>

	<div class="row">
		<a class="btn" href={retryHref} data-sveltekit-reload>Try again</a>
		{#if from && from !== home}
			<a class="btn ghost" href={home} data-sveltekit-reload>Go to {name}</a>
		{/if}
	</div>
</div>

<style>
	.offline {
		max-width: 36rem;
		margin: 0 auto;
		padding: 40px 16px 56px;
	}

	.path {
		font-family: var(--mono);
		overflow-wrap: anywhere;
	}

	.status {
		display: flex;
		align-items: center;
		gap: 10px;
		color: var(--ink-soft);
	}

	.dot {
		flex: none;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--danger);
	}

	.dot.on {
		background: var(--accent-strong);
	}
</style>
