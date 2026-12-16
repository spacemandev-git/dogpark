<!-- /admin/federation: members of other deployments who came here lately, and blocks of a person or an account server's host. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const typedHost = $derived(form && 'values' in form && form.values ? form.values.host : '');
	/** `did:web:dogpark.space` as `dogpark.space`, for reading. */
	const appHost = (app: string) => (app.startsWith('did:web:') ? app.slice('did:web:'.length).replace(/%3A/i, ':') : app);
</script>

<svelte:head>
	<title>Other deployments · Admin · Dog Park</title>
</svelte:head>

<h1>Other deployments</h1>
<p class="muted">
	People whose account is used through another deployment's app can read and post in groups here. Blocking someone ends their sessions through
	other apps at once and refuses their sign-in from then on, through any app and on this site. Someone with an account here who is already
	signed in on this site stays signed in: suspend their account too to end that.
</p>

<section class="stack" style="--gap: 12px">
	<h2>Recent visitors</h2>
	<ActionMessage {form} action="people" />
	{#if data.people.length === 0}
		<p class="muted">Nobody from another deployment has come yet.</p>
	{:else}
		<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
			{#each data.people as person (person.did)}
				<li class="panel stack" style="--gap: 6px">
					<span class="row">
						<strong>{person.displayName || person.handle || person.did}</strong>
						{#if person.blockedAt}<span class="pill danger">Blocked</span>{/if}
					</span>
					<span class="small mono wrap">{person.handle && person.handle !== person.did ? `@${person.handle}` : person.did}</span>
					<span class="muted small">
						{#if person.app}Uses {appHost(person.app)}{/if}{#if person.pdsHost} · account on {person.pdsHost}{/if} · last here {fmtDateTime(new Date(person.lastSeen))}
					</span>
					<form method="POST" action={person.blockedAt ? '?/unblock' : '?/block'}>
						<input type="hidden" name="did" value={person.did} />
						<button class="btn {person.blockedAt ? 'ghost' : 'danger'}" type="submit">{person.blockedAt ? 'Unblock' : 'Block'}</button>
					</form>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section class="stack" style="--gap: 12px">
	<h2>Account servers</h2>
	<p class="muted">Blocks everyone whose account lives on that host, or on a name under it.</p>
	<form method="POST" action="?/blockHost" class="panel stack">
		<ActionMessage {form} action="hosts" />
		<label class="field">
			<span class="label">Host</span>
			<input class="input" name="host" placeholder="pds.example.org" autocomplete="off" autocapitalize="none" spellcheck="false" defaultValue={typedHost} />
		</label>
		<div class="row"><button class="btn danger" type="submit">Block this host</button></div>
	</form>
	{#if data.hosts.length > 0}
		<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
			{#each data.hosts as blocked (blocked.host)}
				<li class="panel row" style="justify-content: space-between; flex-wrap: wrap">
					<span class="stack" style="--gap: 2px">
						<strong class="mono wrap">{blocked.host}</strong>
						<span class="muted small">Blocked {fmtDateTime(new Date(blocked.blockedAt))}</span>
					</span>
					<form method="POST" action="?/unblockHost">
						<input type="hidden" name="host" value={blocked.host} />
						<button class="btn ghost" type="submit">Unblock</button>
					</form>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.wrap {
		overflow-wrap: anywhere;
	}
</style>
