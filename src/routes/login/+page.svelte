<!--
  Signing in on the platform with an atproto account (a Dog Park handle, a Bluesky one, or any other
  server's). It leaves for the account's server and comes back to /auth/callback. New accounts are
  made at /signup, which keeps the community hand-off. When a community sent the person here, its name is on the
  page, and someone already signed in can go straight back to it. Plain forms without enhance: the
  answer is a redirect to another site.
-->
<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const MESSAGES: Record<string, string> = {
		'invalid-handle': 'That does not look like a handle. A handle looks like alice.pack.dogpark.space or alice.bsky.social.',
		'unknown-handle': 'We could not find an account with that handle. Check the spelling, or create an account below.',
		'pds-unreachable': 'We could not reach the server that hosts that account. Try again in a minute.',
		cancelled: 'Sign-in was cancelled. Nothing was changed.',
		expired: 'That sign-in took too long or was already used. Start again.',
		'other-browser': 'That sign-in was started in another browser or tab. Start again here.',
		failed: 'The sign-in did not finish. Start again.',
		'session-gone': 'Sign in again so we can reach your account’s server.',
		'unknown-community': 'The community that sent you here is not one we know. Go back to it and try again.'
	};

	const error = $derived(form?.error ?? data.error);
	const message = $derived(error ? (MESSAGES[error] ?? MESSAGES.failed) : null);
	const handleError = $derived(form?.error === 'invalid-handle' || form?.error === 'unknown-handle');
	const carriedQuery = $derived(
		new URLSearchParams({
			returnTo: data.returnTo,
			...(data.community ? { host: data.community.host, bind: data.community.binding } : {})
		}).toString()
	);
	let pending = $state<'signin' | 'continue' | null>(null);
</script>

<!-- Coming back from the server with the back button restores this page as it was left. -->
<svelte:window onpageshow={() => (pending = null)} />

<svelte:head>
	<title>Sign in{data.community ? ` to ${data.community.name}` : ''} · Dog Park</title>
</svelte:head>

{#snippet carried()}
	<input type="hidden" name="returnTo" value={data.returnTo} />
	{#if data.community}
		<input type="hidden" name="host" value={data.community.host} />
		<input type="hidden" name="bind" value={data.community.binding} />
	{/if}
{/snippet}

<div class="page stack" style="--gap: 24px">
	<header class="stack" style="--gap: 8px">
		<h1>Sign in{data.community ? ` to ${data.community.name}` : ''}</h1>
		<p class="muted">
			Use your atproto account: a Dog Park handle, your Bluesky handle, or one from any other server.
			{#if data.community}One account works in every community on Dog Park.{/if}
		</p>
	</header>

	{#if message}
		<div class="alert {error === 'cancelled' ? '' : 'danger'}" role="alert">{message}</div>
	{/if}

	{#if data.signedInAs && data.community}
		<form method="POST" action="?/continue" class="panel stack" onsubmit={() => (pending = 'continue')}>
			{@render carried()}
			<p>You are signed in to Dog Park as <strong>{data.signedInAs}</strong>.</p>
			{#if data.community.ownDomain}
				<p class="muted">
					You will be signed in at <strong class="mono">{data.community.host}</strong>, {data.community.name}’s own domain. Its
					owner runs that address, not Dog Park. There you see {data.community.name}’s groups only; your chats and other groups
					stay at <span class="mono">{data.community.platformAddress}</span>.
				</p>
			{/if}
			<button class="btn block" type="submit" disabled={pending !== null}>Continue to {data.community.name}</button>
		</form>
		<h2>Or use another account</h2>
	{:else if data.signedInAs}
		<p class="muted">You are signed in as <strong>{data.signedInAs}</strong>.</p>
	{/if}

	<form method="POST" action="?/signin" class="panel stack" onsubmit={() => (pending = 'signin')} novalidate>
		{@render carried()}
		<!-- defaultValue, not value: pressing the button re-renders this form (pending), and a bound
		     `value` would write the server's empty one over what was typed before the form is sent. -->
		<label class="field">
			<span class="label">Your handle</span>
			<input
				class="input"
				type="text"
				name="handle"
				defaultValue={form?.handle ?? ''}
				placeholder="alice.{data.handleDomain}"
				autocomplete="username"
				autocapitalize="none"
				spellcheck="false"
				inputmode="url"
				maxlength="253"
				required
				aria-invalid={handleError}
				aria-describedby="handle-help"
			/>
			<span class="help" id="handle-help">Your own server asks for your password; Dog Park never sees it.</span>
		</label>
		<button class="btn block" type="submit" disabled={pending !== null}>
			{pending === 'signin' ? 'Contacting your server…' : 'Sign in'}
		</button>
	</form>

	<section class="panel stack" aria-labelledby="create-heading">
		<h2 id="create-heading">New here?</h2>
		<p>
			Create a free account on Dog Park’s own server. You choose a handle ending in
			<span class="mono">.{data.handleDomain}</span>, and it works in Bluesky and every other atproto app too.
		</p>
		<a class="btn ghost block" href="/signup?{carriedQuery}">Create an account</a>
	</section>

	{#if data.operator}
		<p class="muted">
			The first time you sign in, we ask you to agree to our <a href="/terms">terms</a>. Trouble signing in? Write to
			<a href="mailto:{data.operator.support}">{data.operator.support}</a>.
		</p>
	{/if}

	{#if data.devAuth}
		<p class="muted">
			Developing locally?
			<a href="/dev/login?{carriedQuery}">Use the development sign-in</a>.
		</p>
	{/if}
</div>
