<!-- What a suspended or blocked account sees after signing in. Every other outcome of the callback is a redirect. -->
<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{data.blocked ? 'Account blocked' : 'Account suspended'} · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#if data.suspended}
	<div class="page stack">
		<h1>Account suspended</h1>
		<p>This account has been suspended from Dog Park, so you have not been signed in. If you think this is a mistake, write to the Dog Park team.</p>
		<p><a class="btn ghost" href="/">Back to the front page</a></p>
	</div>
{:else if data.blocked}
	<div class="page stack">
		<h1>Account blocked</h1>
		<p>This site's admins have blocked this account, or the server it is on, so you have not been signed in. If you think this is a mistake, write to the people who run this site.</p>
		<p><a class="btn ghost" href="/">Back to the front page</a></p>
	</div>
{/if}
