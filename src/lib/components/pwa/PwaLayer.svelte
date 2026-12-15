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

	let { social = false, name }: { social?: boolean; name: string } = $props();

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
	<UpdatePrompt {name} />
	{#if !social}
		<InstallPrompt {name} />
	{/if}
</div>

<style>
	/* Flat cards in the host's colors (the community's on its host: \`/theme.css\`). */
	.pwa-dock {
		position: fixed;
		right: 16px;
		bottom: calc(env(safe-area-inset-bottom, 0px) + 16px);
		z-index: 900;
		display: flex;
		flex-direction: column;
		gap: 12px;
		width: min(22rem, calc(100vw - 32px));
		/* The empty dock must not catch taps meant for the page under it. */
		pointer-events: none;
	}

	/* The social space: at the top of the page under its header, in the room the layouts leave
	   there (--pwa-top), and scrolling away with the page, so no content ever passes under the card. */
	.pwa-dock--social {
		position: absolute;
		top: calc(var(--site-nav, 60px) + 8px);
		bottom: auto;
	}

	/* Shared by the cards in this directory (they render inside the dock). */
	.pwa-dock :global(.pwa-card) {
		pointer-events: auto;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px 16px;
		background: var(--surface, #fff);
		color: var(--ink, #2b2733);
		border: 1px solid var(--line, #e6dfd3);
		border-radius: 14px;
	}

	.pwa-dock :global(.pwa-card__title) {
		margin: 0;
		font-weight: 650;
		font-size: 1rem;
	}

	.pwa-dock :global(.pwa-card__text) {
		margin: 0;
		font-size: 0.95rem;
		line-height: 1.45;
		color: var(--ink-soft, #5c5668);
	}

	.pwa-dock :global(.pwa-card__actions) {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 4px;
	}

	.pwa-dock :global(.pwa-card__button) {
		min-height: 44px;
		padding: 0 18px;
		border: 0;
		border-radius: 999px;
		background: var(--accent-strong, #236b4a);
		color: var(--on-accent, #fff);
		font: inherit;
		font-weight: 650;
		cursor: pointer;
	}

	.pwa-dock :global(.pwa-card__dismiss) {
		min-height: 44px;
		padding: 0 12px;
		border: 0;
		border-radius: 999px;
		background: none;
		color: var(--ink, #2b2733);
		font: inherit;
		cursor: pointer;
	}

	.pwa-dock :global(.pwa-card__dismiss:hover) {
		background: var(--surface-alt, #f3ede3);
	}
</style>
