<!-- The admin area's frame: its sections as tabs, then the page. -->
<script lang="ts">
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const tabs = $derived([
		{ href: '/admin', label: 'Overview' },
		{ href: '/admin/accounts', label: 'Accounts' },
		{ href: '/admin/communities', label: 'Communities' },
		{ href: '/admin/audit', label: 'Audit log' },
		{ href: '/admin/federation', label: 'Other deployments' },
		...(data.approvalsOn ? [{ href: '/admin/requests', label: 'Requests' }] : []),
		...(data.invitesConfigured ? [{ href: '/admin/invites', label: 'Invite codes' }] : [])
	]);

	function current(href: string): 'page' | undefined {
		const path = page.url.pathname;
		return (href === '/admin' ? path === href : path === href || path.startsWith(`${href}/`)) ? 'page' : undefined;
	}
</script>

<div class="page wide stack" style="--gap: 24px">
	<nav class="tabs" aria-label="Admin">
		{#each tabs as tab (tab.href)}
			<a href={tab.href} aria-current={current(tab.href)}>{tab.label}</a>
		{/each}
	</nav>
	{@render children()}
</div>

<style>
	.tabs {
		display: flex;
		flex-wrap: wrap;
		column-gap: 4px;
		border-bottom: 1px solid var(--line);
	}

	.tabs a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0 10px;
		white-space: nowrap;
		color: var(--ink-soft);
		font-weight: 600;
		text-decoration: none;
		border-bottom: 2px solid transparent;
	}

	.tabs a[aria-current='page'] {
		color: var(--ink);
		border-bottom-color: var(--accent-strong);
	}
</style>
