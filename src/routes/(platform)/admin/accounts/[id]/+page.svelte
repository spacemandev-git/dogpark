<!-- /admin/accounts/<id>: who it is, its standing, the actions, and its audit history. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import Confirm from '#lib/components/admin/Confirm.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import Avatar from '#lib/components/member/Avatar.svelte';
	import AuditList from '../../AuditList.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const a = $derived(data.account);
	const facts = $derived([
		['Handle', a.handle ?? '(does not resolve)'],
		['DID', a.did],
		['Email', a.email ? `${a.email}${a.emailVerified ? ' (confirmed)' : ' (not confirmed)'}` : '(none shared)'],
		['Account server', a.pdsUrl ?? '—'],
		['Joined', fmtDateTime(a.createdAt)],
		['Last sign-in', fmtDateTime(a.lastLoginAt)],
		['Sessions', String(data.sessions)]
	]);
</script>

<svelte:head>
	<title>{a.name || a.handle || 'Account'} · Admin · Dog Park</title>
</svelte:head>

<header class="row" style="gap: 16px">
	<Avatar owner={a} size={64} alt="" />
	<div class="stack" style="--gap: 4px; min-width: 0">
		<h1>{a.name || a.handle || a.did}</h1>
		<span class="row">
			{#if a.isSiteAdmin}<span class="pill ok">Site admin</span>{/if}
			{#if a.isSuspended}<span class="pill danger">Suspended</span>{/if}
		</span>
	</div>
</header>

{#if a.isSuspended}
	<p class="alert danger">
		Suspended {fmtDateTime(a.suspendedAt)}{data.suspendedByName ? ` by ${data.suspendedByName}` : ''}. Reason: {a.suspendReason}
	</p>
{/if}

<dl class="panel facts">
	{#each facts as [label, value] (label)}
		<dt class="muted small">{label}</dt>
		<dd class="mono">{value}</dd>
	{/each}
</dl>

<section class="stack">
	<h2>Actions</h2>
	<ActionMessage {form} action={['suspend', 'restore', 'signOut']} />
	{#if a.isSuspended}
		<Confirm label="Restore this account" open={form?.action === 'restore' && !form.ok}>
			<form method="POST" action="?/restore" class="stack">
				<label class="field"><span class="label">Reason (optional, kept in the audit log)</span><input class="input" name="reason" maxlength="500" /></label>
				<div class="row"><button class="btn" type="submit">Restore</button></div>
			</form>
		</Confirm>
	{:else if !data.isSelf && !a.isSiteAdmin}
		<Confirm label="Suspend this account" tone="danger" open={form?.action === 'suspend' && !form.ok}>
			<form method="POST" action="?/suspend" class="stack">
				<p>Every session ends at once, on Dog Park and in every community, and they cannot sign in until restored.</p>
				<label class="field"><span class="label">Reason (kept in the audit log)</span><input class="input" name="reason" maxlength="500" required /></label>
				<div class="row"><button class="btn danger" type="submit">Suspend</button></div>
			</form>
		</Confirm>
	{/if}
	<Confirm label="Sign them out everywhere" open={form?.action === 'signOut' && !form.ok}>
		<form method="POST" action="?/signOut" class="stack">
			<label class="field"><span class="label">Reason (optional, kept in the audit log)</span><input class="input" name="reason" maxlength="500" /></label>
			<div class="row"><button class="btn" type="submit">Sign out everywhere</button></div>
		</form>
	</Confirm>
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
	}

	@media (max-width: 480px) {
		.facts {
			grid-template-columns: 1fr;
			gap: 2px;
		}

		.facts dd {
			margin-bottom: 8px;
		}
	}
</style>
