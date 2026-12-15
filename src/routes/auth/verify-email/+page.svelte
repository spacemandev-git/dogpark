<!--
  Confirm your email: send a code from Dog Park's server, type it in, and the account is read
  again at once. For accounts on other servers, where we cannot send the code, it says where to
  confirm and offers "check again".
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const MESSAGES: Record<string, string> = {
		'rate-limited': 'Your server has sent several codes already. Wait a while, then ask for another.',
		'bad-code': 'That code is not right, or it has expired. Check the latest email, or send a new code.',
		'email-changed': 'The email on your account changed since the code was sent. Send a new code.',
		'no-email': 'Your account has no email address, so there is nothing to confirm.',
		'no-scope': 'Your sign-in does not let Dog Park send the code. Use your account page instead (below).',
		'pds-failed': 'Your server did not answer just now. Try again in a minute.'
	};

	const sent = $derived(form?.action === 'send' && 'sent' in form && form.sent === true);
	const message = $derived(form && 'error' in form && form.error ? (MESSAGES[form.error] ?? MESSAGES['pds-failed']) : null);
	let busy = $state(false);
</script>

<svelte:head>
	<title>Confirm your email · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#snippet recheck(label: string)}
	<form method="POST" action="/account?/recheck">
		<button class="btn" type="submit">{label}</button>
	</form>
{/snippet}

<div class="page stack" style="--gap: 24px">
	<h1>Confirm your email</h1>

	{#if message}
		<div class="alert danger" role="alert">{message}</div>
	{/if}

	{#if !data.email}
		<div class="alert">Your server did not share an email address with Dog Park, so there is nothing to confirm here.</div>
	{:else if data.confirmed}
		<div class="alert ok"><span class="mono">{data.email}</span> is confirmed.</div>
	{:else if data.onOurPds && data.canManage}
		<section class="panel stack">
			<p>We will ask your Dog Park server to email a code to <span class="mono">{data.email}</span>.</p>
			<form
				method="POST"
				action="?/send"
				use:enhance={() => {
					busy = true;
					return async ({ update }) => {
						await update();
						busy = false;
					};
				}}
			>
				<button class="btn {sent ? 'ghost' : ''}" type="submit" disabled={busy}>{sent ? 'Send another code' : 'Email me a code'}</button>
			</form>
			{#if sent}
				<p class="alert ok" role="status">Sent. It can take a minute; check your spam folder too.</p>
			{/if}
		</section>

		<form method="POST" action="?/confirm" class="panel stack">
			<input type="hidden" name="returnTo" value={data.returnTo} />
			<label class="field">
				<span class="label">Code from the email</span>
				<input
					class="input"
					type="text"
					name="code"
					placeholder="ABCDE-12345"
					autocomplete="one-time-code"
					autocapitalize="characters"
					spellcheck="false"
					maxlength="64"
					required
					aria-invalid={form?.action === 'confirm' && 'error' in form}
				/>
			</label>
			<button class="btn block" type="submit">Confirm</button>
		</form>
	{:else}
		<section class="panel stack">
			{#if data.onOurPds}
				<p>Confirm <span class="mono">{data.email}</span> on <a href={data.accountPage} rel="noopener">your account page at {data.issuerHost}</a>, then come back and check again.</p>
			{:else}
				<p>Your account lives on <span class="mono">{data.issuerHost}</span>. Confirm <span class="mono">{data.email}</span> there, then come back and check again.</p>
			{/if}
			{@render recheck('Check again')}
		</section>
	{/if}

	<p><a href={data.returnTo}>Skip for now</a></p>
</div>
