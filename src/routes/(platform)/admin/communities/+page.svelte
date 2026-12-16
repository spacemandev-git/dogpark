<!-- /admin/communities: the certificates paid for, a search box, the communities it finds (newest first), and more communities for one person. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import Confirm from '#lib/components/admin/Confirm.svelte';
	import Pager from '#lib/components/admin/Pager.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const values = $derived(form && 'values' in form ? (form.values as Record<string, string> | undefined) : undefined);

	function href(page: number): string {
		const params = new URLSearchParams();
		if (data.q) params.set('q', data.q);
		if (data.status) params.set('status', data.status);
		if (page > 1) params.set('page', String(page));
		return `/admin/communities${params.size ? `?${params}` : ''}`;
	}

	const STATUS_LABEL: Record<string, string> = { provisioning: 'Being made', active: 'Open', suspended: 'Suspended' };
</script>

<svelte:head>
	<title>Communities · Admin · Dog Park</title>
</svelte:head>

<h1>Communities</h1>

<section class="panel stack" style="--gap: 4px" aria-label="Custom domain certificates">
	{#if data.domainsEnabled}
		<p>
			<strong>{data.certificates.domains}</strong> domain {data.certificates.domains === 1 ? 'certificate' : 'certificates'} and
			<strong>{data.certificates.wildcards}</strong> wildcard {data.certificates.wildcards === 1 ? 'certificate' : 'certificates'} (member handles) are held, across every community.
		</p>
		<p class="muted small">
			Each is paid for monthly; a wildcard costs about ten times a domain's. A certificate is asked for only once a domain is verified, a wildcard only when its community turns member handles on, and both are given up when the domain goes or stops pointing here.
			{#if data.certificates.pending}{data.certificates.pending} more {data.certificates.pending === 1 ? 'claim is' : 'claims are'} not verified yet and cost nothing.{/if}
		</p>
	{:else}
		<p class="muted">Custom domains are off on this server (no FLY_CERTS_TOKEN), so no certificates are held.</p>
	{/if}
</section>

<form method="GET" class="panel stack" role="search">
	<label class="field">
		<span class="label">Find a community</span>
		<input class="input" type="search" name="q" defaultValue={data.q} placeholder="Name, address, domain, or the maker's DID" autocomplete="off" />
	</label>
	<label class="field">
		<span class="label">Status</span>
		<select class="input" name="status" value={data.status}>
			<option value="">Any</option>
			<option value="provisioning">Being made</option>
			<option value="active">Open</option>
			<option value="suspended">Suspended</option>
		</select>
	</label>
	<div class="row"><button class="btn" type="submit">Search</button></div>
</form>

{#if data.rows.length === 0}
	<p class="muted">No communities match.</p>
{:else}
	<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
		{#each data.rows as row (row.id)}
			<li class="panel">
				<a class="stack" style="--gap: 2px; text-decoration: none; color: inherit" href="/admin/communities/{row.id}">
					<span class="row">
						<strong>{row.name}</strong>
						<span class={['pill', { ok: row.status === 'active', danger: row.status === 'suspended' }]}>{STATUS_LABEL[row.status] ?? row.status}</span>
						{#if !row.listed}<span class="pill">Unlisted</span>{/if}
					</span>
					<span class="muted small mono">{row.primaryHost}</span>
					<span class="muted small">Made {fmtDateTime(new Date(row.createdAt))} by {row.maker.name || row.maker.handle || row.maker.did}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}

<Pager page={data.page} pages={data.pages} total={data.total} noun="communities" prevHref={data.page > 1 ? href(data.page - 1) : null} nextHref={data.page < data.pages ? href(data.page + 1) : null} />

<section class="stack">
	<h2>More communities for one person</h2>
	<p class="muted">Everyone may make {data.perPerson} communities. An address is never reused, so this is what stops one person taking many. Past it, making another is refused until you allow more here.</p>
	<ActionMessage {form} action="allowance" />
	<Confirm label="Let someone make more communities" open={form?.action === 'allowance' && !form.ok}>
		<form method="POST" action="?/allowance" class="stack">
			<label class="field"><span class="label">Their DID</span><input class="input mono" name="did" required maxlength="200" defaultValue={values?.did ?? ''} autocomplete="off" /></label>
			<label class="field"><span class="label">How many more than everyone (0 takes the extra away)</span><input class="input" name="extra" inputmode="numeric" required defaultValue={values?.extra ?? '1'} /></label>
			<label class="field"><span class="label">Reason (kept in the audit log)</span><input class="input" name="reason" maxlength="500" required defaultValue={values?.reason ?? ''} /></label>
			<div class="row"><button class="btn" type="submit">Save</button></div>
		</form>
	</Confirm>
</section>
