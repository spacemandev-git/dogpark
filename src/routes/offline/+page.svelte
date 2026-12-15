<!--
  What the installed app shows when there is no connection and the page asked for was never saved
  on this device. Prerendered (+page.ts); the service worker sends people here with `?from=<path>`,
  which is read in the browser because a prerendered page has no query string at build time.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { online } from 'svelte/reactivity/window';

	/** The page they were trying to open, if it is a path on this site. */
	let from = $state<string | null>(null);

	onMount(() => {
		const requested = new URLSearchParams(location.search).get('from');
		// Only a path here: never `//other.site` or a full URL.
		if (requested && requested.startsWith('/') && !requested.startsWith('//')) from = requested;
	});

	const retryHref = $derived(from ?? '/');
	const isOnline = $derived(online.current !== false);
</script>

<svelte:head>
	<title>Offline · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="cf-page">
	<div class="cf-container cf-container--narrow">
		<section class="offline cf-panel" aria-labelledby="offline-title">
			<p class="cf-eyebrow">Signal lost // offline</p>
			<h1 id="offline-title" class="cf-h1 cf-aberration-rift">You're offline</h1>
			<p class="cf-lead">
				{#if from}
					<span class="cf-mono path">{from}</span> hasn't been saved on this device yet, so it can't
					open without a connection.
				{:else}
					This page hasn't been saved on this device yet, so it can't open without a connection.
				{/if}
			</p>
			<p class="cf-muted">
				Pages you have opened before, like the home page, still open offline. Anything you need to be
				signed in for, such as your profile, needs a connection every time.
			</p>

			<p class="status" role="status">
				<span class={['dot', { 'dot--on': isOnline }]} aria-hidden="true"></span>
				{isOnline ? 'You seem to be back online. Try again.' : 'Waiting for a connection.'}
			</p>

			<div class="cf-cluster actions">
				<a class="cf-btn" href={retryHref} data-sveltekit-reload>Try again</a>
				{#if from && from !== '/'}
					<a class="cf-btn cf-btn--ghost" href="/" data-sveltekit-reload>Home page</a>
				{/if}
			</div>
		</section>
	</div>
</div>

<style>
	.offline {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		margin-top: clamp(0rem, 4vw, 2rem);
	}

	.offline h1 {
		margin: 0;
	}

	.offline p {
		margin: 0;
	}

	.path {
		color: var(--cf-core-white);
		overflow-wrap: anywhere;
	}

	.status {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		font-family: var(--cf-font-mono);
		font-size: var(--cf-text-caption);
		letter-spacing: 0.06em;
		color: var(--cf-fg-muted);
	}

	.dot {
		flex: none;
		width: 10px;
		height: 10px;
		background: var(--cf-crimson);
		clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
	}

	.dot--on {
		background: var(--cf-acid-green);
	}

	.actions {
		margin-top: 0.5rem;
	}
</style>
