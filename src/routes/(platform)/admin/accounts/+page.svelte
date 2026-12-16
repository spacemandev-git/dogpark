<!-- /admin/accounts: a search box and the accounts it finds, newest first. -->
<script lang="ts">
	import Pager from '#lib/components/admin/Pager.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	function href(page: number): string {
		const params = new URLSearchParams();
		if (data.q) params.set('q', data.q);
		if (data.suspended) params.set('suspended', '1');
		if (page > 1) params.set('page', String(page));
		return `/admin/accounts${params.size ? `?${params}` : ''}`;
	}
</script>

<svelte:head>
	<title>Accounts · Admin · Dog Park</title>
</svelte:head>

<h1>Accounts</h1>

<form method="GET" class="panel stack" role="search">
	<label class="field">
		<span class="label">Find an account</span>
		<input class="input" type="search" name="q" defaultValue={data.q} placeholder="Name, handle, email or DID" autocomplete="off" />
	</label>
	<label class="row"><input type="checkbox" name="suspended" value="1" defaultChecked={data.suspended} /> Only suspended accounts</label>
	<div class="row"><button class="btn" type="submit">Search</button></div>
</form>

{#if data.rows.length === 0}
	<p class="muted">No accounts match.</p>
{:else}
	<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
		{#each data.rows as row (row.id)}
			<li class="panel">
				<a class="stack" style="--gap: 2px; text-decoration: none; color: inherit" href="/admin/accounts/{row.id}">
					<span class="row">
						<strong>{row.name || row.handle || row.did}</strong>
						{#if row.isSiteAdmin}<span class="pill ok">Site admin</span>{/if}
						{#if row.isSuspended}<span class="pill danger">Suspended</span>{/if}
					</span>
					<span class="muted small mono">{row.handle ?? row.did}</span>
					<span class="muted small">Joined {fmtDateTime(row.createdAt)} · last sign-in {fmtDateTime(row.lastLoginAt)}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}

<Pager page={data.page} pages={data.pages} total={data.total} noun="accounts" prevHref={data.page > 1 ? href(data.page - 1) : null} nextHref={data.page < data.pages ? href(data.page + 1) : null} />
