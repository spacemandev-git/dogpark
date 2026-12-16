<!-- /admin/invites: make a code, and the codes the PDS has, with who used each. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const values = $derived(form && 'values' in form && form.values ? form.values : { uses: '1', note: '' });
</script>

<svelte:head>
	<title>Invite codes · Admin · Dog Park</title>
</svelte:head>

<h1>Invite codes</h1>
<p class="muted">Our account server is closed to open sign-up on this install: a new account needs one of these codes.</p>

<form method="POST" action="?/create" class="panel stack">
	<ActionMessage {form} action="create" />
	<label class="field">
		<span class="label">How many accounts it can make</span>
		<input class="input" name="uses" inputmode="numeric" defaultValue={values.uses} />
		<span class="help">1 to {data.limits.maxUses}.</span>
	</label>
	<label class="field">
		<span class="label">Note (who it is for)</span>
		<input class="input" name="note" maxlength={data.limits.note} defaultValue={values.note} />
	</label>
	<div class="row"><button class="btn" type="submit">Make a code</button></div>
</form>

<ActionMessage {form} action="disable" />
{#if data.listError}
	<p class="alert danger" role="alert">The account server did not list its codes: {data.listError}</p>
{:else if data.invites.length === 0}
	<p class="muted">No codes yet.</p>
{:else}
	<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
		{#each data.invites as invite (invite.code)}
			<li class="panel stack" style="--gap: 6px">
				<span class="row">
					<strong class="mono">{invite.code}</strong>
					{#if invite.disabled}<span class="pill danger">Disabled</span>{:else}<span class="pill ok">{invite.remaining} of {invite.useCount} left</span>{/if}
				</span>
				<span class="muted small">
					Made {fmtDateTime(invite.createdAt)}{invite.createdByName ? ` by ${invite.createdByName}` : ''}{invite.madeHere ? '' : ' outside this site'}{invite.note ? ` · ${invite.note}` : ''}
				</span>
				{#each invite.uses as use (use.did)}
					<span class="small">
						Used {fmtDateTime(use.usedAt)} by
						{#if use.accountId}<a href="/admin/accounts/{use.accountId}">{use.accountName || use.handle}</a>{:else}<span class="mono">{use.did}</span>{/if}
					</span>
				{/each}
				{#if !invite.disabled}
					<form method="POST" action="?/disable">
						<input type="hidden" name="code" value={invite.code} />
						<button class="btn ghost" type="submit">Disable</button>
					</form>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
