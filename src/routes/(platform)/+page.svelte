<!--
  The platform's front page, for now: what Dog Park is and the way in. A later task designs it.
-->
<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Dog Park: a home for your community</title>
	<meta name="description" content="Dog Park hosts communities: groups, posts, polls, channels, events with tickets, and end-to-end encrypted chat, in an app people install from the web." />
</svelte:head>

<div class="page stack" style="--gap: 24px">
	<h1>A home for your community</h1>
	<p>
		Dog Park hosts communities. Each one gets its own app at its own address, with groups, posts,
		polls, channels, events with tickets, and end-to-end encrypted chat. People install it from the
		web, and can add groups from other communities to the app they already use.
	</p>
	<p>
		Your account is an atproto account: the same one works in every community here, and in Bluesky
		and other atproto apps too.
	</p>
	<div class="row">
		{#if data.user}
			<a class="btn" href="/account">Your account</a>
		{:else}
			<a class="btn" href="/login">Sign in or create an account</a>
		{/if}
	</div>
</div>
