<!--
  The bar at the top of every page, `--site-nav` tall. On the platform: Dog Park, then Sign in, or
  Account (and Admin for a site admin). In a community's app: the community's name, then Sign in,
  or Home and Sign out. The community app puts its own buttons in it on phones
  (`nav-tools.svelte.ts`). It holds at most three items beside the name, so it needs no menu at 360px.
-->
<script lang="ts">
	import { page } from '$app/state';
	import Search from '@lucide/svelte/icons/search';
	import Settings from '@lucide/svelte/icons/settings';
	import type { SessionUser } from '#lib/server/core/types.ts';
	import { navTools } from './nav-tools.svelte.ts';
	import { signOutForgettingPush } from './sign-out.ts';

	let {
		user,
		site,
		social = false
	}: { user: SessionUser | null; site: { kind: 'platform' | 'community'; name: string }; social?: boolean } = $props();

	const TOOL_ICONS = { search: Search, settings: Settings };

	const returnTo = $derived(encodeURIComponent(page.url.pathname + page.url.search));

	function current(href: string): 'page' | undefined {
		const path = page.url.pathname;
		return path === href || path.startsWith(`${href}/`) ? 'page' : undefined;
	}
</script>

<nav class="nav" aria-label={site.name}>
	<a class="brand" href="/">
		<img src="/favicon-48.png" width="28" height="28" alt="" />
		<span class="name">{site.name}</span>
	</a>

	<div class="items">
		{#each navTools.items as tool (tool.id)}
			{@const Icon = TOOL_ICONS[tool.icon]}
			{#if tool.href}
				<a class="tool" href={tool.href} aria-label={tool.label} title={tool.label} aria-current={current(tool.href)}>
					<Icon size={20} aria-hidden="true" />
				</a>
			{:else}
				<button type="button" class="tool" aria-label={tool.label} title={tool.label} aria-haspopup={tool.popup} onclick={() => tool.onclick?.()}>
					<Icon size={20} aria-hidden="true" />
				</button>
			{/if}
		{/each}

		{#if !user}
			{#if !page.url.pathname.startsWith('/login')}
				<a class="link strong" href="/login?returnTo={returnTo}">Sign in</a>
			{/if}
		{:else if site.kind === 'platform'}
			<a class="link" href="/account" aria-current={current('/account')}>Account</a>
			{#if user.isSiteAdmin}
				<a class="link" href="/admin" aria-current={current('/admin')}>Admin</a>
			{/if}
		{:else}
			<a class="link" href="/home" aria-current={current('/home')}>Home</a>
			<form method="POST" action="/logout" onsubmit={social ? signOutForgettingPush : undefined}>
				<button class="link" type="submit">Sign out</button>
			</form>
		{/if}
	</div>
</nav>

<style>
	.nav {
		position: fixed;
		inset: 0 0 auto 0;
		z-index: 1000;
		height: var(--site-nav, 56px);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 max(12px, env(safe-area-inset-right)) 0 max(12px, env(safe-area-inset-left));
		background: var(--surface, #fff);
		border-bottom: 1px solid var(--line, #e4dfd3);
		font-family: var(--font, system-ui, sans-serif);
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		min-height: 44px;
		color: var(--ink, #23211c);
		font-weight: 700;
		text-decoration: none;
	}

	.brand img {
		flex: none;
		border-radius: 8px;
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.items {
		display: flex;
		align-items: center;
		gap: 2px;
		flex: none;
	}

	.items form {
		margin: 0;
	}

	.tool,
	.link {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		padding: 0 10px;
		border: 0;
		border-radius: 999px;
		background: none;
		color: var(--ink, #23211c);
		font: 600 0.95rem var(--font, system-ui, sans-serif);
		text-decoration: none;
		cursor: pointer;
	}

	.tool:hover,
	.link:hover,
	[aria-current='page'] {
		background: var(--surface-alt, #f2efe8);
	}

	.link.strong {
		background: var(--accent-strong, #2f6b4f);
		color: var(--on-accent, #fff);
	}
</style>
