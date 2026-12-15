<!-- The foot of the platform's pages: what Dog Park is, who provides it, and where else to go. -->
<script lang="ts">
	import { SOURCE_URL, type Operator } from './operator.ts';

	let { signedIn, operator }: { signedIn: boolean; operator: Operator | null } = $props();
</script>

<footer class="footer">
	<div class="inner">
		<div class="about">
			<p class="brand">
				<img src="/icons/192.png" width="28" height="28" alt="" />
				Dog Park
			</p>
			<p class="muted small">A home for communities, starting in Chicago. Open source, and you can also run it on your own server.</p>
			{#if operator}
				<p class="muted small">Dog Park is provided by <a href={operator.url}>{operator.name}</a>, a <span class="nowrap">501(c)(3)</span> nonprofit.</p>
			{/if}
		</div>
		<nav aria-label="Dog Park" class="links">
			<a href="/communities">Communities</a>
			<a href="/start">Start a community</a>
			{#if signedIn}
				<a href="/account">Your account</a>
			{:else}
				<a href="/login">Sign in</a>
				<a href="/signup">Create an account</a>
			{/if}
			{#if operator}
				<a href="/terms">Terms</a>
				<a href="/privacy">Privacy</a>
				<a href="mailto:{operator.support}">Help</a>
			{/if}
			<a href={SOURCE_URL}>Source code</a>
		</nav>
	</div>
</footer>

<style>
	.footer {
		border-top: 1px solid var(--line);
		background: var(--surface-alt);
	}

	.inner {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 24px;
		max-width: 72rem;
		margin: 0 auto;
		padding: 32px 16px calc(32px + env(safe-area-inset-bottom));
	}

	.about {
		display: flex;
		flex-direction: column;
		gap: 8px;
		max-width: 26rem;
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		font: 700 1.1rem var(--display);
	}

	.brand img {
		border-radius: 8px;
	}

	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 4px;
		align-content: flex-start;
		max-width: 32rem;
		margin-left: -10px;
	}

	.links a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0 10px;
		color: var(--ink);
		font-weight: 600;
	}
</style>
