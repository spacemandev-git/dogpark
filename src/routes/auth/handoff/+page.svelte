<!-- A hand-off that did not sign anyone in. Every good one is a redirect. -->
<script lang="ts">
	import { page } from '$app/state';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const name = $derived(page.data.site?.name ?? 'this community');
</script>

<svelte:head>
	<title>Sign-in did not finish · {name}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="page stack">
	{#if data.problem === 'suspended'}
		<h1>Account suspended</h1>
		<p>This account has been suspended, so you have not been signed in to {name}.</p>
	{:else}
		<h1>Sign-in did not finish</h1>
		<p>
			{#if data.problem === 'other-browser'}
				That sign-in was started in another browser. Start again here.
			{:else}
				That sign-in link has already been used or is too old. Start again; it only takes a moment.
			{/if}
		</p>
		<p><a class="btn" href="/login">Sign in to {name}</a></p>
	{/if}
</div>
