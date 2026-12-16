<!--
  "Before you go on": the terms, for someone signed in who has not agreed to them. Plain forms
  without enhance, because going on may mean going to a community's own address.
-->
<script lang="ts">
	import TermsCheck from '#lib/platform/TermsCheck.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let agreed = $state(false);
</script>

<svelte:head>
	<title>{data.changed ? 'Our terms have changed' : 'Before you go on'} · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="page stack" style="--gap: 24px">
	<header class="stack" style="--gap: 8px">
		<h1>{data.changed ? 'Our terms have changed' : 'Before you go on'}</h1>
		<p class="muted">
			{#if data.community}{data.community.name} is on Dog Park, which is provided by {data.operator.name}, a nonprofit.{:else}Dog Park is provided by {data.operator.name}, a nonprofit.{/if}
			{data.changed ? 'Please read the new terms and agree to them to keep using it.' : 'It is free, and these are the terms for using it.'}
		</p>
		{#if data.community?.ownDomain}
			<p class="muted">
				You go on to <strong class="mono">{data.community.host}</strong>, {data.community.name}’s own domain. Its owner runs that
				address, not Dog Park.
			</p>
		{/if}
	</header>

	<form method="POST" class="panel stack" style="--gap: 18px">
		<input type="hidden" name="version" value={data.operator.terms} />
		<input type="hidden" name="returnTo" value={data.returnTo} />
		{#if data.community}
			<input type="hidden" name="host" value={data.community.host} />
			<input type="hidden" name="bind" value={data.community.binding} />
		{/if}
		<ul>
			<li>What you post stays yours.</li>
			<li>Be decent to people, and do not break the law here.</li>
			<li>Members run the communities, groups and events. We do not.</li>
			<li>What you post in public can be copied by others.</li>
		</ul>
		<TermsCheck name="agree" bind:checked={agreed} error={agreed ? undefined : form?.message} />
		<button class="btn block" type="submit">{data.community ? `Continue to ${data.community.name}` : 'Continue'}</button>
	</form>

	<div class="stack" style="--gap: 4px">
		<p class="muted">
			You are signed in as <strong>{data.signedInAs}</strong>. If you do not agree, sign out, or
			<a href="/account#delete-heading">delete what Dog Park keeps about you</a>.
		</p>
		<form method="POST" action="/logout">
			<button class="link-btn" type="submit">Sign out</button>
		</form>
	</div>
</div>

<style>
	ul {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding-left: 1.25rem;
	}
</style>
