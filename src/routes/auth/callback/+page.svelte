<!-- What a suspended account sees after signing in. Every other outcome of the callback is a redirect. -->
<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Account suspended · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#if data.suspended}
	<div class="page stack">
		<h1>Account suspended</h1>
		<p>This account has been suspended from Dog Park, so you have not been signed in. If you think this is a mistake, write to the Dog Park team.</p>
		<p><a class="btn ghost" href="/">Back to the front page</a></p>
	</div>
{/if}
