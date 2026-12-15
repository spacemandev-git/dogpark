<!--
  Everything the installable app adds on top of the page, mounted once in the root layout: the
  offline tag under the nav, and the update and install cards, stacked so they never overlap each
  other. The cards are small and dismissible.

  On the site's own pages they sit in the bottom corner, above the phone's home indicator (safe
  area); the nav stays clear. In the social space (`social`) the bottom of the screen belongs to
  the composers, the forms' buttons and the tab bar, so nothing floats there: the install offer
  lives in Settings instead of a card, and the update card sits at the top of the page, under the
  nav, on the right. It must not cover what is there either (a page's own header buttons), so
  while it is up its height goes to `--pwa-top` on the document, and the social layouts make that
  much room at the top: the main column and the sidebar start lower, a chat's column is that much
  shorter.
-->
<script lang="ts">
	import InstallPrompt from './InstallPrompt.svelte';
	import OfflineIndicator from './OfflineIndicator.svelte';
	import UpdatePrompt from './UpdatePrompt.svelte';

	let { social = false }: { social?: boolean } = $props();

	/**
	 * Keeps `--pwa-top` on the document at the room the social layouts leave at the top: the cards'
	 * height and a gap under them, only while one is up (the empty dock is 0 high).
	 */
	function reserveRoom(dock: HTMLElement) {
		const root = document.documentElement;
		const measure = () => {
			const height = dock.getBoundingClientRect().height;
			if (height > 0) root.style.setProperty('--pwa-top', `${Math.ceil(height) + 16}px`);
			else root.style.removeProperty('--pwa-top');
		};
		const observer = new ResizeObserver(measure);
		observer.observe(dock);
		measure();
		return () => {
			observer.disconnect();
			root.style.removeProperty('--pwa-top');
		};
	}
</script>

<OfflineIndicator />

<div class={['pwa-dock', { 'pwa-dock--social': social }]} {@attach social && reserveRoom}>
	<UpdatePrompt />
	{#if !social}
		<InstallPrompt />
	{/if}
</div>

<style>
	.pwa-dock {
		position: fixed;
		right: var(--cf-gutter);
		bottom: calc(env(safe-area-inset-bottom, 0px) + 1rem);
		z-index: 900;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		width: min(22rem, calc(100vw - 2 * var(--cf-gutter)));
		/* The empty dock must not catch taps meant for the page under it. */
		pointer-events: none;
	}

	/* The social space: at the top of the page under the nav, in the room the layouts leave there
	   (--pwa-top), and scrolling away with the page, so no content ever passes under the card. */
	.pwa-dock--social {
		position: absolute;
		top: calc(var(--cf-nav-height) + 0.5rem);
		bottom: auto;
	}

	/* Shared by the cards in this directory (they render inside the dock). */
	.pwa-dock :global(.pwa-card) {
		pointer-events: auto;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		padding: 0.85rem 1rem;
		background: linear-gradient(145deg, #1c0b36, #0b0418);
		border: 1px solid var(--cf-border-subtle);
		border-left: 3px solid var(--cf-cyan);
		box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
	}

	.pwa-dock :global(.pwa-card__title) {
		margin: 0;
		font-family: var(--cf-font-mono);
		font-size: var(--cf-text-micro);
		font-weight: 700;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--cf-cyan);
	}

	.pwa-dock :global(.pwa-card__text) {
		margin: 0;
		font-size: 0.95rem;
		line-height: 1.45;
		color: var(--cf-fg);
	}

	.pwa-dock :global(.pwa-card__actions) {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin-top: 0.3rem;
	}

	/* A link-styled button still needs a 44px target. */
	.pwa-dock :global(.pwa-card__dismiss) {
		min-height: 44px;
		padding-inline: 0.25rem;
	}
</style>
