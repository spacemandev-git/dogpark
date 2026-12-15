<!--
  A small tag at the bottom of the screen while the browser has no connection, so a page shown from
  the service worker's saved copy is not mistaken for a live one. Above the app's tab bar where
  there is one; at the bottom it covers no heading.
-->
<script lang="ts">
	import { online } from 'svelte/reactivity/window';

	// `online.current` is undefined during server rendering: show nothing until the browser says.
	const offline = $derived(online.current === false);
</script>

{#if offline}
	<p class="offline-tag" role="status">
		<span class="offline-tag__dot" aria-hidden="true"></span>
		Offline: showing saved pages
	</p>
{/if}

<style>
	.offline-tag {
		position: fixed;
		bottom: calc(env(safe-area-inset-bottom, 0px) + 16px);
		left: 50%;
		z-index: 950;
		transform: translateX(-50%);
		display: flex;
		align-items: center;
		gap: 8px;
		max-width: calc(100vw - 32px);
		margin: 0;
		padding: 6px 14px;
		font-size: 0.875rem;
		font-weight: 650;
		white-space: nowrap;
		color: var(--ink, #2b2733);
		background: var(--surface, #fff);
		border: 1px solid var(--control, #858091);
		border-radius: 999px;
		pointer-events: none;
	}

	/* The app's tab bar (AppShell), shown below 900px. */
	@media (max-width: 899px) {
		:global(html:has(nav.tabbar)) .offline-tag {
			bottom: calc(env(safe-area-inset-bottom, 0px) + 84px);
		}
	}

	.offline-tag__dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--danger, #a33447);
	}
</style>
