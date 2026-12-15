<!-- The frame of /terms and /privacy: the title and date, the short version in a panel, then the text. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { termsDate } from './operator.ts';

	let { title, version, short, children }: { title: string; version: string; short: Snippet; children: Snippet } = $props();
</script>

<article class="page legal">
	<header class="stack" style="--gap: 8px">
		<h1>{title}</h1>
		<p class="muted">In force from {termsDate(version)}</p>
	</header>

	<section class="panel short" aria-labelledby="short-heading">
		<h2 id="short-heading">The short version</h2>
		{@render short()}
		<p class="muted small">This is a summary to help you. The full text below is what counts.</p>
	</section>

	<div class="text">
		{@render children()}
	</div>
</article>

<style>
	.legal {
		display: flex;
		flex-direction: column;
		gap: 32px;
	}

	.short {
		display: flex;
		flex-direction: column;
		gap: 12px;
		background: var(--surface-alt);
	}

	/* The pages write plain h2, p and ul; they are spaced here. */
	.text {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.text :global(h2) {
		margin-top: 22px;
	}

	.legal :global(ul) {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding-left: 1.25rem;
	}
</style>
