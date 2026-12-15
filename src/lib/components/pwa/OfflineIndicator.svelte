<!--
  A small tag under the nav while the browser has no connection, so a page shown from the
  service worker's saved copy is not mistaken for a live one.
-->
<script lang="ts">
	import { online } from 'svelte/reactivity/window';

	// `online.current` is undefined during server rendering: show nothing until the browser says.
	const offline = $derived(online.current === false);
</script>

{#if offline}
	<p class="offline-tag" role="status">
		<span class="offline-tag__dot" aria-hidden="true"></span>
		Offline · showing saved pages
	</p>
{/if}

<style>
	.offline-tag {
		position: fixed;
		top: calc(var(--cf-nav-height) + 0.5rem);
		left: 50%;
		z-index: 950;
		transform: translateX(-50%);
		display: flex;
		align-items: center;
		gap: 0.5rem;
		max-width: calc(100vw - 2 * var(--cf-gutter));
		margin: 0;
		padding: 0.35rem 0.8rem;
		font-family: var(--cf-font-mono);
		font-size: var(--cf-text-micro);
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		white-space: nowrap;
		color: var(--cf-core-white);
		background: var(--cf-rift-chamber);
		border: 1px solid var(--cf-volt-yellow);
		clip-path: var(--cf-clip-prism-tag);
		pointer-events: none;
	}

	.offline-tag__dot {
		width: 8px;
		height: 8px;
		background: var(--cf-volt-yellow);
		clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
	}
</style>
