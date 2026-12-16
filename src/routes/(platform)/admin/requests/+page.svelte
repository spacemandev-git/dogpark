<!-- /admin/requests: who is waiting for a yes to their request for an account. -->
<script lang="ts">
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import RequestList from '#lib/platform/RequestList.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const ours = $derived(data.requests.filter((r) => !r.community));
	const theirs = $derived(data.requests.filter((r) => r.community));
</script>

<svelte:head>
	<title>Requests · Admin · Dog Park</title>
</svelte:head>

<h1>Requests for an account</h1>
<p class="muted">
	People connecting from another country have to ask for an account. The audit log keeps who answered, and Invite codes shows the account each
	yes became.
</p>
<ActionMessage {form} action="requests" />

<section class="panel stack">
	<h2>Yours to answer</h2>
	{#if ours.length}<RequestList requests={ours} />{:else}<p>Nobody is waiting.</p>{/if}
</section>

<section class="panel stack">
	<h2>For a community</h2>
	<p class="muted">Its own admins have these too. Answer one yourself when they are slow, or when it looks like spam.</p>
	{#if theirs.length}<RequestList requests={theirs} showCommunity />{:else}<p>Nobody is waiting.</p>{/if}
</section>
