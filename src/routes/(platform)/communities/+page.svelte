<!--
  /communities: every listed community, with a search by name or address. The search is a GET form,
  so it works before any script; with script it follows typing (replacing the history entry).
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import CommunityMark from '#lib/platform/CommunityMark.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let timer: ReturnType<typeof setTimeout> | undefined;
	function search(event: Event) {
		const value = (event.currentTarget as HTMLInputElement).value;
		clearTimeout(timer);
		timer = setTimeout(() => {
			const url = value.trim() ? `?q=${encodeURIComponent(value.trim())}` : '/communities';
			void goto(url, { replace: true, reset: false });
		}, 200);
	}
</script>

<svelte:head>
	<title>Communities · Dog Park</title>
	<meta name="description" content="Communities on Dog Park you can find and join." />
</svelte:head>

<div class="dir">
	<header class="head">
		<span class="tag" style="--tag-bg: var(--sky); --tag-ink: var(--sky-ink)">Directory</span>
		<h1>Communities</h1>
		<p class="muted">Communities that chose to be listed. Others open only by their address.</p>
	</header>

	<form class="search" method="GET" role="search">
		<label class="sr-only" for="q">Search by name or address</label>
		<input
			class="input"
			id="q"
			type="search"
			name="q"
			defaultValue={data.q}
			placeholder="Search by name or address"
			autocomplete="off"
			autocapitalize="none"
			spellcheck="false"
			oninput={search}
		/>
		<button class="btn" type="submit">Search</button>
	</form>

	<p class="sr-only" role="status">
		{data.q ? `${data.results.length} found` : ''}
	</p>

	{#if data.results.length}
		<ul class="list">
			{#each data.results as c (c.slug)}
				<li class="card">
					<CommunityMark slug={c.slug} name={c.name} accent={c.accent} iconVersion={c.iconVersion} size={56} />
					<div class="body">
						<h2><a href={c.origin}>{c.name}</a></h2>
						<p class="address small">{c.host}</p>
						{#if c.description}<p class="desc">{c.description}</p>{/if}
					</div>
				</li>
			{/each}
		</ul>
	{:else if data.q}
		<div class="empty">
			<p><strong>Nothing matches “{data.q}”.</strong></p>
			<p class="muted">Try part of the name, or the address. An unlisted community does not show here.</p>
		</div>
	{:else}
		<div class="empty">
			<p><strong>No community is listed yet.</strong></p>
			<p class="muted">Start one, and tick "Show it in the directory" to be the first here.</p>
			<a class="btn" href="/start">Start a community</a>
		</div>
	{/if}

	{#if data.total > 0}
		<p class="muted small">Want yours here? <a href="/start">Start a community</a>, or list an existing one from its settings.</p>
	{/if}
</div>

<style>
	.dir {
		display: flex;
		flex-direction: column;
		gap: 24px;
		max-width: 72rem;
		margin: 0 auto;
		padding: calc(var(--site-nav) + clamp(28px, 5vw, 56px)) 16px 72px;
	}

	.head {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.head h1 {
		font-size: clamp(2rem, 5vw, 3rem);
		letter-spacing: -0.03em;
	}

	.search {
		display: flex;
		gap: 8px;
		max-width: 36rem;
	}

	.search .input {
		flex: 1;
		min-height: 48px;
	}

	.list {
		display: grid;
		gap: 12px;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.card {
		position: relative;
		display: flex;
		gap: 14px;
		align-items: flex-start;
		padding: 18px;
		border: 1px solid var(--line);
		border-radius: var(--radius-lg);
		background: var(--surface);
	}

	.card:hover {
		border-color: var(--control);
	}

	.card:focus-within {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}

	.body {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}

	.body h2 {
		font-size: 1.15rem;
	}

	.body a {
		color: var(--ink);
		text-decoration: none;
	}

	.body a:focus-visible {
		outline: none;
	}

	/* The whole card is the link's target. */
	.body a::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
	}

	.address {
		color: var(--ink-soft);
	}

	.desc {
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.empty {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 10px;
		padding: 28px;
		border: 1.5px dashed var(--control);
		border-radius: var(--radius-lg);
	}
</style>
