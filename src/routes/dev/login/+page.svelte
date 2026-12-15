<!-- Development sign-in. See +page.server.ts: this page does not exist in production. -->
<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let email = $state('');
</script>

<svelte:head>
	<title>Development sign-in · {data.siteName}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="page stack" style="--gap: 24px">
	<header class="stack" style="--gap: 8px">
		<h1>Development sign-in</h1>
		<p class="muted">
			Signs you in to {data.siteName} as any email, as if an atproto account with that email had just come
			back from its server. Only on a development server with DEV_AUTH=1.
		</p>
	</header>

	{#if form?.message}
		<div class="alert danger" role="alert">{form.message}</div>
	{/if}

	<form method="POST" class="panel stack">
		<input type="hidden" name="returnTo" value={data.returnTo} />
		<input type="hidden" name="host" value={data.host} />
		<input type="hidden" name="bind" value={data.bind} />
		<label class="field">
			<span class="label">Email</span>
			<input class="input" type="email" name="email" bind:value={email} required autocomplete="off" />
		</label>
		<label class="field">
			<span class="label">Handle (optional)</span>
			<input class="input" type="text" name="handle" placeholder="alice.pack.dogpark.test" autocomplete="off" />
		</label>
		<label class="row">
			<input type="checkbox" name="confirmed" checked />
			<span>The server says this email is confirmed</span>
		</label>
		<button class="btn" type="submit">Sign in</button>
	</form>

	{#if data.people.length}
		<section class="stack" style="--gap: 8px">
			<h2>People to try</h2>
			<ul class="stack" style="--gap: 0; padding: 0; margin: 0; list-style: none">
				{#each data.people as person (person.email)}
					<li class="row">
						<button type="button" class="link-btn" onclick={() => (email = person.email)}>{person.email}</button>
						<span class="muted small">{person.name}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
