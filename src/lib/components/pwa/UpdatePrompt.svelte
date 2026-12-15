<!--
  "New version available — reload". A new deploy's service worker installs in the background and
  waits (src/service-worker/index.ts never skips waiting on its own), so an open tab keeps the
  scripts it started with. This offers the switch; nobody is ever moved over mid-task.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { updated } from '$app/state';

	/** The installed worker waiting to take over, when there is one. */
	let waiting = $state<ServiceWorker | null>(null);
	let later = $state(false);
	let registration: ServiceWorkerRegistration | undefined;
	let switching = false;
	let lastCheck = 0;

	/** Asks the browser to look for a new service worker, at most every ten minutes. */
	function checkForUpdate(force = false) {
		if (!registration || (!force && Date.now() - lastCheck < 10 * 60_000)) return;
		lastCheck = Date.now();
		registration.update().catch(() => {});
	}

	function watch(reg: ServiceWorkerRegistration) {
		registration = reg;
		// A worker that is already waiting matters only if this page has one in control now;
		// on a first visit there is nothing to replace.
		if (reg.waiting && navigator.serviceWorker.controller) waiting = reg.waiting;
		reg.addEventListener('updatefound', () => {
			const incoming = reg.installing;
			incoming?.addEventListener('statechange', () => {
				if (incoming.state === 'installed' && navigator.serviceWorker.controller) {
					waiting = incoming;
					later = false;
				}
			});
		});
	}

	onMount(() => {
		if (!('serviceWorker' in navigator)) return;

		const onControllerChange = () => {
			// Only the switch asked for here reloads; the first install also changes the controller.
			if (switching) location.reload();
		};
		const onVisible = () => {
			if (document.visibilityState === 'visible') checkForUpdate();
		};

		navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
		document.addEventListener('visibilitychange', onVisible);
		void navigator.serviceWorker.ready.then(watch);

		return () => {
			navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	// SvelteKit noticed a new deploy (version.json or a response header): look for its worker now.
	$effect(() => {
		if (updated.current) checkForUpdate(true);
	});

	function reload() {
		if (!waiting) return location.reload();
		switching = true;
		waiting.postMessage({ type: 'SKIP_WAITING' });
		// If the new worker never takes over (another tab holding on, a browser quirk), reload anyway:
		// the page then loads from the network.
		setTimeout(() => location.reload(), 4000);
	}
</script>

{#if waiting && !later}
	<div class="pwa-card" role="status" aria-live="polite">
		<p class="pwa-card__title">New version available</p>
		<p class="pwa-card__text">Reload to get the latest Dog Park.</p>
		<div class="pwa-card__actions">
			<button type="button" class="cf-btn cf-btn--sm" onclick={reload}>Reload</button>
			<button type="button" class="cf-link-btn pwa-card__dismiss" onclick={() => (later = true)}>
				Later
			</button>
		</div>
	</div>
{/if}
