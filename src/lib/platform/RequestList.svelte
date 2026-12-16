<!--
  The people waiting to be let in, with a yes and a no for each: for a community's admins on
  /manage/<slug>, and for site admins on /admin/requests. Each page has the two actions.
-->
<script lang="ts">
	import { enhance } from '$app/forms';

	interface Request {
		id: string;
		name: string;
		note: string;
		country: string;
		createdAt: Date;
		community: { slug: string; name: string } | null;
	}

	let { requests, showCommunity = false }: { requests: readonly Request[]; showCommunity?: boolean } = $props();

	// UTC, so the server's and the browser's rendering agree.
	const asked = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
	let busy = $state('');
</script>

<ul>
	{#each requests as r (r.id)}
		<li>
			<p class="who"><strong>{r.name}</strong> from {r.country}</p>
			<p class="note">{r.note}</p>
			<p class="muted small">
				Asked {asked.format(r.createdAt)}{#if showCommunity}, {r.community ? `for ${r.community.name} (${r.community.slug})` : 'on Dog Park itself'}{/if}
			</p>
			<form
				method="POST"
				class="row"
				use:enhance={() => {
					busy = r.id;
					return async ({ update }) => {
						await update();
						busy = '';
					};
				}}
			>
				<input type="hidden" name="request" value={r.id} />
				<button class="btn" type="submit" formaction="?/approveRequest" disabled={busy !== ''} aria-label="Approve {r.name}">Approve</button>
				<button class="btn ghost" type="submit" formaction="?/declineRequest" disabled={busy !== ''} aria-label="Decline {r.name}">Decline</button>
			</form>
		</li>
	{/each}
</ul>

<style>
	ul {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 16px 0;
		border-top: 1px solid var(--line);
	}

	li:first-child {
		border-top: 0;
		padding-top: 0;
	}

	.who,
	.note {
		overflow-wrap: anywhere;
	}

	.note {
		white-space: pre-line;
	}
</style>
