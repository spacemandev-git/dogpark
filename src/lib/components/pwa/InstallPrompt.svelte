<!--
  Offers to install the site as an app, on the site's own pages (the social space offers it in
  Settings instead, where a card would sit over its composers and buttons). Chrome, Edge and Android
  hand us `beforeinstallprompt`, which `keepInstallPrompt` holds back for this card and the Settings
  button alike, replayed when someone presses "Install app". iPhone and iPad have no such event, so
  there we explain the Share menu instead. It waits until someone has moved to a second page or
  spent half a minute here, so it never covers the first screen of a first visit. Hidden when
  already running as an installed app, and for 90 days after "Not now" (remembered in this
  browser only).
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { keepInstallPrompt, pwa } from '#lib/social/data/pwa.svelte.ts';

	let { name }: { name: string } = $props();

	const DISMISSED_KEY = 'dogpark:install-dismissed-at';
	const QUIET_FOR_MS = 90 * 24 * 60 * 60 * 1000;
	/** Without a second page view, the offer comes after this long on the site. */
	const ENGAGED_AFTER_MS = 30_000;

	let mounted = $state(false);
	let engaged = $state(false);
	let dismissed = $state(true);

	// `pwa.install` reads the browser, so only once mounted.
	const offer = $derived(mounted ? pwa.install : 'unavailable');
	const visible = $derived(!dismissed && engaged && (offer === 'available' || offer === 'ios'));

	// The first page load is an 'enter'; any navigation after it means the visitor is looking around.
	afterNavigate(({ type }) => {
		if (type !== 'enter') engaged = true;
	});

	function readDismissed(): boolean {
		try {
			const at = Number(localStorage.getItem(DISMISSED_KEY));
			return Number.isFinite(at) && at > 0 && Date.now() - at < QUIET_FOR_MS;
		} catch {
			return false;
		}
	}

	onMount(() => {
		keepInstallPrompt();
		mounted = true;
		dismissed = readDismissed();
		const timer = setTimeout(() => (engaged = true), ENGAGED_AFTER_MS);
		return () => clearTimeout(timer);
	});

	async function install() {
		// The prompt can be used once; after it the card goes (installed, or nothing left to offer).
		if (!(await pwa.promptInstall())) dismiss();
	}

	function dismiss() {
		dismissed = true;
		try {
			localStorage.setItem(DISMISSED_KEY, String(Date.now()));
		} catch {
			// Private browsing without storage: it stays hidden for this page view only.
		}
	}
</script>

{#if visible}
	<div class="pwa-card" role="region" aria-label="Install the app">
		<p class="pwa-card__title">{name} as an app</p>
		{#if offer === 'available'}
			<p class="pwa-card__text">Install it for an icon on your home screen, notifications, and pages that open offline.</p>
			<div class="pwa-card__actions">
				<button type="button" class="pwa-card__button" onclick={install}>Install app</button>
				<button type="button" class="pwa-card__dismiss" onclick={dismiss}>Not now</button>
			</div>
		{:else}
			<p class="pwa-card__text">
				Tap
				<svg class="share" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
					<path d="M10 2v11M6 6l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" />
					<path d="M5 9H3v9h14V9h-2" fill="none" stroke="currentColor" stroke-width="1.8" />
				</svg>
				<strong>Share</strong>, then <strong>Add to Home Screen</strong>.
			</p>
			<div class="pwa-card__actions">
				<button type="button" class="pwa-card__dismiss" onclick={dismiss}>Got it</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.share {
		display: inline-block;
		vertical-align: -0.15em;
		color: var(--accent-strong, currentColor);
	}
</style>
