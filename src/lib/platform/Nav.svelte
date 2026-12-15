<!--
  The bar at the top of every page on the platform's host (the root layout renders it there only).
  Dog Park by Onion DAO, the site's pages, then Sign in, or Account (and Admin for a site admin). Below 760px the
  page links fold into a menu built on <details>, so it opens before any script has run.
-->
<script lang="ts">
	import { page } from '$app/state';
	import type { SessionUser } from '#lib/server/core/types.ts';

	let { user, siteName }: { user: SessionUser | null; siteName: string } = $props();

	const LINKS = [{ href: '/communities', label: 'Communities' }] as const;

	const returnTo = $derived(encodeURIComponent(page.url.pathname + page.url.search));
	const onLogin = $derived(page.url.pathname.startsWith('/login'));

	function current(href: string): 'page' | undefined {
		const path = page.url.pathname;
		return path === href || path.startsWith(`${href}/`) ? 'page' : undefined;
	}

	let menu = $state<HTMLDetailsElement>();
	// A link followed inside the menu leaves it open on the next page otherwise.
	$effect(() => {
		void page.url.pathname;
		if (menu) menu.open = false;
	});
</script>

{#snippet links()}
	{#each LINKS as link (link.href)}
		<a class="link" href={link.href} aria-current={current(link.href)}>{link.label}</a>
	{/each}
	<a class="link" href="/start" aria-current={current('/start')}>Start a community</a>
{/snippet}

{#snippet account()}
	{#if user}
		<a class="link" href="/account" aria-current={current('/account')}>Account</a>
		{#if user.isSiteAdmin}
			<a class="link" href="/admin" aria-current={current('/admin')}>Admin</a>
		{/if}
	{/if}
{/snippet}

<nav class="nav" aria-label={siteName}>
	<a class="brand" href="/">
		<img src="/icons/192.png" width="32" height="32" alt="" />
		<span class="name">{siteName}{#if page.data.operator}<small>by {page.data.operator.name}</small>{/if}</span>
	</a>

	<div class="wide">
		{@render links()}
		{@render account()}
	</div>

	<div class="end">
		{#if !user && !onLogin}
			<a class="link strong" href="/login?returnTo={returnTo}">Sign in</a>
		{/if}
		<details class="menu" bind:this={menu}>
			<summary class="link" aria-label="Menu">
				<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
					<path d="M3 6h16M3 11h16M3 16h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
				</svg>
			</summary>
			<div class="sheet">
				{@render links()}
				{@render account()}
			</div>
		</details>
	</div>
</nav>

<style>
	.nav {
		position: fixed;
		inset: 0 0 auto 0;
		z-index: 1000;
		height: var(--site-nav, 60px);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 max(12px, env(safe-area-inset-right)) 0 max(12px, env(safe-area-inset-left));
		background: var(--bg);
		border-bottom: 1px solid var(--line);
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		min-height: 44px;
		padding-right: 6px;
		color: var(--ink);
		font: 700 1.15rem var(--display);
		letter-spacing: -0.01em;
		text-decoration: none;
	}

	.brand img {
		flex: none;
		border-radius: 10px;
		background: var(--surface-alt);
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		line-height: 1.15;
	}

	.name small {
		display: block;
		color: var(--ink-soft);
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0;
	}

	.wide {
		display: none;
		align-items: center;
		gap: 2px;
		margin-left: auto;
	}

	.end {
		display: flex;
		align-items: center;
		gap: 4px;
		flex: none;
	}

	.link {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		padding: 0 12px;
		border-radius: 999px;
		color: var(--ink);
		font: 600 0.95rem var(--font);
		text-decoration: none;
		cursor: pointer;
		white-space: nowrap;
	}

	.link:hover,
	.link[aria-current='page'] {
		background: var(--surface-alt);
	}

	.link.strong {
		background: var(--accent-strong);
		color: var(--on-accent);
	}

	.menu {
		position: relative;
	}

	.menu summary {
		list-style: none;
	}

	.menu summary::-webkit-details-marker {
		display: none;
	}

	.menu[open] summary {
		background: var(--surface-alt);
	}

	.sheet {
		position: absolute;
		right: 0;
		top: calc(100% + 8px);
		display: flex;
		flex-direction: column;
		align-items: stretch;
		min-width: 220px;
		padding: 8px;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--surface);
	}

	.sheet .link {
		justify-content: flex-start;
		border-radius: 10px;
	}

	@media (min-width: 760px) {
		.wide {
			display: flex;
		}

		.menu {
			display: none;
		}
	}
</style>
