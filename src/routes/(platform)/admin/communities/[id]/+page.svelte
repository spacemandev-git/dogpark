<!-- /admin/communities/<id>: the community at a glance, its limits and domains, how its making went, the actions, and its history. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import CommunityReport from '#lib/components/admin/CommunityReport.svelte';
	import Confirm from '#lib/components/admin/Confirm.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import AuditList from '../../AuditList.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const c = $derived(data.community);
	const values = $derived(form && 'values' in form ? (form.values as Record<string, string> | undefined) : undefined);

	const STATUS_LABEL: Record<string, string> = { provisioning: 'Being made', active: 'Open', suspended: 'Suspended' };
	const LIMIT_LABEL: Record<string, string> = {
		members: 'Members',
		groups: 'Groups besides the home group',
		storageBytes: 'Media storage',
		uploadBytes: 'Largest upload',
		customDomains: 'Custom domains'
	};
	const STEP_LABEL: Record<string, string> = {
		made: 'making its home group',
		group_created: 'giving its home group the community’s address',
		handle_set: 'publishing the community',
		active: 'done'
	};

	const isBytes = (name: string) => name === 'storageBytes' || name === 'uploadBytes';
	function show(name: string, value: number | null | undefined): string {
		if (value === undefined) return '—';
		if (value === null) return 'No limit';
		if (!isBytes(name)) return value.toLocaleString('en-US');
		const mb = value / (1024 * 1024);
		return mb >= 1024 ? `${(mb / 1024).toLocaleString('en-US', { maximumFractionDigits: 1 })} GB` : `${Math.round(mb).toLocaleString('en-US')} MB`;
	}
	/** An override as it is typed back into the form: megabytes for sizes, `none` for no limit. */
	function typed(name: string, value: number | null | undefined): string {
		if (value === undefined) return '';
		if (value === null) return 'none';
		return String(isBytes(name) ? Math.round(value / (1024 * 1024)) : value);
	}

	const facts = $derived([
		['Address', c.primaryHost],
		['Every host', c.hosts.join(', ')],
		['Home group', c.homeGroupDid ?? '(not made yet)'],
		['Made', fmtDateTime(new Date(c.createdAt))],
		['Listed in the directory', c.listed ? 'Yes' : 'No'],
		['ID', c.id]
	]);
</script>

<svelte:head>
	<title>{c.name} · Communities · Admin · Dog Park</title>
</svelte:head>

<header class="stack" style="--gap: 4px">
	<h1>{c.name}</h1>
	<span class="row">
		<span class={['pill', { ok: c.status === 'active', danger: c.status === 'suspended' }]}>{STATUS_LABEL[c.status] ?? c.status}</span>
	</span>
</header>

<dl class="panel facts">
	{#each facts as [label, value] (label)}
		<dt class="muted small">{label}</dt>
		<dd class="mono">{value}</dd>
	{/each}
	<dt class="muted small">Made by</dt>
	<dd>
		{#if data.maker}
			<a href="/admin/accounts/{data.maker.id}">{data.maker.name || data.maker.handle || c.createdBy}</a>
		{:else}
			<span class="mono">{c.createdBy}</span>
		{/if}
		<span class="muted small">· has made {data.allowance.made} of the {data.allowance.total} {data.allowance.total === 1 ? 'community' : 'communities'} they may make</span>
	</dd>
</dl>

{#if c.status === 'provisioning'}
	<section class="stack">
		<h2>Being made</h2>
		{#if data.provision.error}
			<p class="alert danger">Stopped while {STEP_LABEL[data.provision.step] ?? data.provision.step}: {data.provision.error}</p>
		{:else}
			<p class="muted">Next: {STEP_LABEL[data.provision.step] ?? data.provision.step}. It is tried again every minute or so.</p>
		{/if}
		<ActionMessage {form} action="retry" />
		<form method="POST" action="?/retry" class="row"><button class="btn" type="submit">Try again now</button></form>
	</section>
{/if}

<CommunityReport report={data.report} />

<section class="stack">
	<h2>Limits</h2>
	{#if data.warnings.length}
		<p class="alert">Near a limit: {data.warnings.map((w) => `${LIMIT_LABEL[w.name] ?? w.name} ${show(w.name, w.used)} of ${show(w.name, w.limit)}`).join('; ')}.</p>
	{/if}
	<div class="panel limits">
		<span class="muted small">Limit</span><span class="muted small">Used</span><span class="muted small">Everyone’s</span><span class="muted small">Now</span>
		{#each data.limits as l (l.name)}
			<span>{LIMIT_LABEL[l.name] ?? l.name}</span>
			<span>{l.used === null ? '—' : show(l.name, l.used)}</span>
			<span>{show(l.name, l.everyone)}</span>
			<strong>{show(l.name, l.effective)}{l.override !== undefined ? ' (set by hand)' : ''}</strong>
		{/each}
	</div>

	<ActionMessage {form} action="limits" />
	<Confirm label="Set limits by hand" open={form?.action === 'limits' && !form.ok}>
		<form method="POST" action="?/limits" class="stack">
			<p class="muted small">Empty keeps everyone’s limit. A number replaces it (sizes in MB); “none” is no limit. A lower limit only stops what is new: nothing already there is removed.</p>
			{#each data.limits as l (l.name)}
				<label class="field">
					<span class="label">{LIMIT_LABEL[l.name] ?? l.name}{isBytes(l.name) ? ' (MB)' : ''}</span>
					<input class="input" name={l.name} defaultValue={values?.[l.name] ?? typed(l.name, l.override)} autocomplete="off" />
				</label>
			{/each}
			<label class="field"><span class="label">Reason (kept in the audit log)</span><input class="input" name="reason" maxlength="500" required defaultValue={values?.reason ?? ''} /></label>
			<div class="row"><button class="btn" type="submit">Save limits</button></div>
		</form>
	</Confirm>
</section>

<section class="stack">
	<h2>Domains</h2>
	{#if !data.domainsEnabled}
		<p class="muted">Custom domains are off on this server (no FLY_CERTS_TOKEN).</p>
	{/if}
	{#if data.domains.length === 0}
		<p class="muted">No custom domains.</p>
	{:else}
		<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
			{#each data.domains as d (d.id)}
				<li class="panel stack" style="--gap: 2px">
					<span class="row">
						<strong class="mono">{d.host}</strong>
						<span class={['pill', { ok: d.status === 'verified', danger: d.status === 'failed' }]}>{d.status}</span>
						{#if d.isPrimary}<span class="pill">Primary</span>{/if}
						{#if d.handlesReady}<span class="pill">Member handles</span>{/if}
						{#if d.wildcardRequested}<span class="pill">Wildcard certificate</span>{/if}
					</span>
					<span class="small">Certificate: {d.certMessage}{d.certDetail ? ` (${d.certDetail})` : ''}</span>
					<span class="muted small">Last checked {fmtDateTime(d.lastCheckedAt ? new Date(d.lastCheckedAt) : null)}{d.misses ? ` · ${d.misses} failed check(s) in a row` : ''}</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

{#if data.approvalsOn}
	<section class="stack">
		<h2>Requests for an account</h2>
		<p class="muted">
			{#if data.approvesSignups}
				Its admins can say yes to people asking for an account from a country sign-up is not open to (5 a day, and 50 a day for every community together).
			{:else}
				People asking for an account through this community from a country sign-up is not open to wait on <a href="/admin/requests">your list</a>. Its admins cannot see or answer them.
			{/if}
		</p>
		<ActionMessage {form} action="approvals" />
		<Confirm label={data.approvesSignups ? 'Stop its admins approving' : 'Let its admins approve'} open={form?.action === 'approvals' && !form.ok}>
			<form method="POST" action="?/approvals" class="stack">
				<input type="hidden" name="on" value={data.approvesSignups ? '' : 'on'} />
				{#if !data.approvesSignups}<p>Each yes makes a new account on our account server. Allow this only for a community you know.</p>{/if}
				<label class="field">
					<span class="label">Reason ({data.approvesSignups ? 'optional, ' : ''}kept in the audit log)</span>
					<input class="input" name="reason" maxlength="500" required={!data.approvesSignups} />
				</label>
				<div class="row"><button class="btn" type="submit">{data.approvesSignups ? 'Stop' : 'Allow'}</button></div>
			</form>
		</Confirm>
	</section>
{/if}

<section class="stack">
	<h2>Actions</h2>
	<ActionMessage {form} action={['suspend', 'restore']} />
	{#if c.status === 'suspended'}
		<Confirm label="Restore this community" open={form?.action === 'restore' && !form.ok}>
			<form method="POST" action="?/restore" class="stack">
				<label class="field"><span class="label">Reason (optional, kept in the audit log)</span><input class="input" name="reason" maxlength="500" /></label>
				<div class="row"><button class="btn" type="submit">Restore</button></div>
			</form>
		</Confirm>
	{:else}
		<Confirm label="Suspend this community" tone="danger" open={form?.action === 'suspend' && !form.ok}>
			<form method="POST" action="?/suspend" class="stack">
				<p>Its app shows everyone a notice that it is closed, and its API refuses. Nothing is deleted, and restoring opens it again as it was.</p>
				<label class="field"><span class="label">Reason (kept in the audit log)</span><input class="input" name="reason" maxlength="500" required /></label>
				<div class="row"><button class="btn danger" type="submit">Suspend</button></div>
			</form>
		</Confirm>
	{/if}
</section>

<section class="stack">
	<h2>History</h2>
	<AuditList rows={data.history} />
</section>

<style>
	.facts {
		display: grid;
		grid-template-columns: minmax(7rem, max-content) 1fr;
		gap: 8px 16px;
		margin: 0;
	}

	.facts dd {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.limits {
		display: grid;
		grid-template-columns: 1fr auto auto auto;
		gap: 6px 16px;
		align-items: baseline;
	}

	@media (max-width: 480px) {
		.facts {
			grid-template-columns: 1fr;
			gap: 2px;
		}

		.facts dd {
			margin-bottom: 8px;
		}

		.limits {
			grid-template-columns: 1fr auto;
		}

		.limits > :nth-child(4n + 2),
		.limits > :nth-child(4n + 3) {
			display: none;
		}
	}
</style>
