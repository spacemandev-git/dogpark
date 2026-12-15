<!-- /admin: the numbers, and what admins did last. -->
<script lang="ts">
	import AuditList from './AuditList.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const stats = $derived([
		{ label: 'Accounts', value: data.counts.accounts },
		{ label: 'Signed in this week', value: data.counts.signedInLastWeek },
		{ label: 'Suspended', value: data.counts.suspended },
		{ label: 'Site admins', value: data.counts.siteAdmins }
	]);
</script>

<svelte:head>
	<title>Admin · Dog Park</title>
</svelte:head>

<h1>Admin</h1>

<ul class="stats">
	{#each stats as stat (stat.label)}
		<li class="panel"><strong>{stat.value.toLocaleString('en-US')}</strong><span class="muted small">{stat.label}</span></li>
	{/each}
</ul>

<section class="stack">
	<h2>Latest actions</h2>
	<AuditList rows={data.recent} />
	<p><a href="/admin/audit">The whole audit log</a></p>
</section>

<style>
	.stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.stats li {
		display: grid;
		gap: 4px;
	}

	.stats strong {
		font-size: 1.6rem;
	}
</style>
