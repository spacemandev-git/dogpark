<!--
  The page for anything that goes wrong: a URL that is not there, or a server error. A signed-out
  visitor is also offered sign-in, because the admin area answers "not found" to anyone it does not know.
-->
<script lang="ts">
	import { page } from '$app/state';

	const notFound = $derived(page.status === 404);
	const site = $derived(page.data.site?.name as string | undefined);
	const home = $derived(page.data.site?.kind === 'community' ? '/home' : '/');
	const returnTo = $derived(encodeURIComponent(page.url.pathname + page.url.search));
</script>

<svelte:head>
	<title>{notFound ? 'Page not found' : 'Something went wrong'}{site ? ` · ${site}` : ''}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="page stack">
	<h1>{notFound ? 'Nothing here' : 'Something went wrong'}</h1>
	<p>
		{#if notFound}
			There is no page at this address. It may have moved, or the link may be wrong.
		{:else}
			We hit a problem showing this page. Trying again in a moment usually works.
		{/if}
	</p>
	<div class="row">
		<a class="btn" href={home}>{site ? `Back to ${site}` : 'Back to the front page'}</a>
		{#if notFound && !page.data.user}
			<a class="btn ghost" href="/login?returnTo={returnTo}">Sign in</a>
		{/if}
	</div>
</div>
