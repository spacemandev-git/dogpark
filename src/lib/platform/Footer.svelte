<!-- The foot of the platform's pages: where else to go, and one line about what Dog Park is. -->
<script lang="ts">
	let { signedIn }: { signedIn: boolean } = $props();
</script>

<footer class="footer">
	<div class="inner">
		<div class="about">
			<p class="brand">
				<img src="/icons/192.png" width="28" height="28" alt="" />
				Dog Park
			</p>
			<p class="muted small">A home for communities, starting in Chicago. Open software you can also run on your own server.</p>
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
		align-items: center;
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
