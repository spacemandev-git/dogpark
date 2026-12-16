<!--
  Making an account on Dog Park's own server. The steps, all in this page:
  1. Turnstile (or, on an install without it, an invite code the person brings);
  2. `/signup/code` checks the name and the Turnstile token and answers one single-use invite code;
  3. the browser makes the account at our PDS with that code. The password goes to the PDS only:
     its field has no `name` and the form never submits to this site;
  4. "Sign in with your new password": the ordinary sign-in, with the new handle filled in.
  When the PDS refuses (name taken, email in use, weak password), the reason shows by its field and
  the same unused code is tried again, with no new Turnstile check.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import TermsCheck from '#lib/platform/TermsCheck.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type Field = 'name' | 'email' | 'password' | 'invite' | 'terms' | 'form';
	interface Turnstile {
		render(el: HTMLElement, options: Record<string, unknown>): string;
		reset(id: string): void;
	}

	const NAME = /^[a-z0-9](?:[a-z0-9-]{1,16}[a-z0-9])$/;
	const CODE_ERRORS: Record<string, [Field, string]> = {
		'invalid-name': ['name', 'Use 3 to 18 letters, numbers or hyphens, not starting or ending with a hyphen.'],
		'name-taken': ['name', 'That name is taken. Try another.'],
		terms: ['form', 'Our terms changed while this page was open. Reload the page and try again.'],
		'too-many': ['form', 'Too many tries from here. Wait ten minutes and try again.'],
		'full-today': ['form', 'Dog Park has made as many new accounts as it allows in a day. Try again tomorrow.'],
		'pds-unreachable': ['form', 'We could not reach our account server. Try again in a minute.']
	};

	let name = $state('');
	let email = $state('');
	let password = $state('');
	let inviteCode = $state('');
	let agreed = $state(false);
	/** The minted (or typed) code, kept for a retry until the PDS has used it. */
	let code = $state<string | null>(null);
	let token = $state('');
	let errors = $state<Partial<Record<Field, string>>>({});
	let busy = $state(false);
	let hydrated = $state(false);
	let created = $state<{ handle: string } | null>(null);

	let widgetId: string | null = null;
	let turnstile: Turnstile | null = null;

	const handle = $derived(`${name.trim().toLowerCase() || 'yourname'}.${data.handleDomain}`);
	const carried = $derived({
		returnTo: data.returnTo,
		...(data.community ? { host: data.community.host, bind: data.community.binding } : {})
	});

	// Until the page runs, the form must not submit: without this page's code it would go nowhere useful.
	onMount(() => {
		hydrated = true;
	});

	/**
	 * Turnstile's script is loaded here, on this page only, and the widget rendered explicitly so
	 * it can be reset when a new token is needed.
	 */
	function turnstileWidget(el: HTMLElement) {
		const render = () => {
			turnstile = (window as unknown as { turnstile: Turnstile }).turnstile;
			widgetId = turnstile.render(el, {
				sitekey: data.siteKey,
				action: 'signup',
				callback: (t: string) => (token = t),
				'expired-callback': () => (token = ''),
				'error-callback': () => (token = '')
			});
		};
		if ((window as unknown as { turnstile?: Turnstile }).turnstile) return void render();
		const script = document.createElement('script');
		script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
		script.async = true;
		script.onload = render;
		script.onerror = () => (errors = { form: 'The check that you are a person did not load. Reload the page to try again.' });
		document.head.append(script);
	}

	function newToken() {
		token = '';
		if (turnstile && widgetId !== null) turnstile.reset(widgetId);
	}

	async function getCode(): Promise<string | null> {
		if (data.mode === 'invite') return inviteCode.trim() || null;
		if (code) return code;
		const res = await fetch('/signup/code', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name: name.trim().toLowerCase(), token, ...(data.operator ? { terms: data.operator.terms } : {}) })
		}).catch(() => null);
		const body = (await res?.json().catch(() => null)) as { code?: string; error?: string } | null;
		if (res?.ok && body?.code) return (code = body.code);
		// The token is spent, or was refused: the next try needs a new one.
		newToken();
		const [field, message] = CODE_ERRORS[body?.error ?? ''] ?? ['form', 'The check that you are a person did not pass. Do it again, then press Create account.'];
		errors = { [field]: message };
		return null;
	}

	/** What the PDS said, put by the field it is about. */
	function pdsError(error: string, message: string): Partial<Record<Field, string>> {
		const text = message.toLowerCase();
		if (error === 'HandleNotAvailable' || text.includes('handle already')) return { name: 'That name is taken. Try another.' };
		if (error === 'InvalidHandle' || error === 'UnsupportedDomain') return { name: message || 'That name cannot be used.' };
		if (error === 'InvalidInviteCode') {
			if (data.mode === 'invite') return { invite: 'That invite code is not valid, or has been used.' };
			code = null;
			newToken();
			return { form: 'That code ran out. Do the check again, then press Create account.' };
		}
		if (text.includes('email')) return { email: text.includes('taken') || text.includes('use') ? 'That email already has an account. Sign in instead.' : message };
		if (error === 'InvalidPassword' || text.includes('password')) return { password: message || 'Choose a longer password.' };
		return { form: message || 'Our account server refused that. Try again.' };
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const wanted: Partial<Record<Field, string>> = {};
		if (!NAME.test(name.trim().toLowerCase())) wanted.name = CODE_ERRORS['invalid-name']![1];
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) wanted.email = 'Enter the email you want to use for this account.';
		if (password.length < 8) wanted.password = 'Use at least 8 characters.';
		if (data.mode === 'invite' && !inviteCode.trim()) wanted.invite = 'Enter your invite code.';
		if (data.operator && !agreed) wanted.terms = 'Check this box to create an account.';
		if (data.mode === 'turnstile' && !code && !token) wanted.form = 'Finish the check that you are a person first.';
		errors = wanted;
		if (Object.keys(wanted).length) return;

		busy = true;
		try {
			const inviteToUse = await getCode();
			if (!inviteToUse) return;
			const res = await fetch(`${data.pdsUrl}/xrpc/com.atproto.server.createAccount`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ handle, email: email.trim(), password, inviteCode: inviteToUse })
			}).catch(() => null);
			if (!res) {
				errors = { form: 'We could not reach our account server. Try again in a minute.' };
				return;
			}
			// The PDS answers with session tokens; they are dropped here, unread. The sign-in that
			// follows makes the real session.
			const body = (await res.json().catch(() => ({}))) as { handle?: string; error?: string; message?: string };
			if (!res.ok) {
				errors = pdsError(body.error ?? '', body.message ?? '');
				return;
			}
			password = '';
			code = null;
			created = { handle: body.handle ?? handle };
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>Create an account{data.community ? ` for ${data.community.name}` : ''} · Dog Park</title>
</svelte:head>

<div class="page stack" style="--gap: 24px">
	{#if created}
		<header class="stack" style="--gap: 8px">
			<h1>Your account is ready</h1>
			<p>You are <strong class="mono">{created.handle}</strong>. We sent a message to your email so you can confirm it.</p>
		</header>
		<form method="POST" action="/login?/signin" class="panel stack">
			<input type="hidden" name="handle" value={created.handle} />
			<input type="hidden" name="new" value="1" />
			{#if data.operator}<input type="hidden" name="terms" value={data.operator.terms} />{/if}
			{#each Object.entries(carried) as [key, value] (key)}
				<input type="hidden" name={key} value={value} />
			{/each}
			<p>Your account’s server asks for your password once more, then brings you back{data.community ? ` to ${data.community.name}` : ''}.</p>
			<button class="btn block" type="submit">Sign in with your new password</button>
		</form>
	{:else}
		<header class="stack" style="--gap: 8px">
			<h1>Create an account{data.community ? ` for ${data.community.name}` : ''}</h1>
			<p class="muted">
				Your account lives on Dog Park’s own server. It works in every community here, and in Bluesky and other atproto apps.
			</p>
		</header>

		{#if data.unknownCommunity}
			<div class="alert danger" role="alert">The community that sent you here is not one we know. Go back to it and try again.</div>
		{/if}
		{#if data.signedInAs}
			<p class="muted">You are signed in as <strong>{data.signedInAs}</strong>. You can still make a second account.</p>
		{/if}

		{#if data.mode === 'closed'}
			<div class="alert" role="status">Sign-up is closed on this server for now. If you already have an account, <a href="/login?{new URLSearchParams(carried)}">sign in</a>.</div>
		{:else}
			<form class="panel stack" onsubmit={submit} novalidate>
				<label class="field">
					<span class="label">Name</span>
					<input
						class="input"
						bind:value={name}
						autocomplete="username"
						autocapitalize="none"
						spellcheck="false"
						maxlength="18"
						required
						aria-invalid={!!errors.name}
						aria-describedby="name-help"
						oninput={() => (errors = { ...errors, name: undefined })}
					/>
					<span class="help" id="name-help">Your handle will be <span class="mono">{handle}</span></span>
					{#if errors.name}<span class="error-text">{errors.name}</span>{/if}
				</label>

				<label class="field">
					<span class="label">Email</span>
					<input class="input" type="email" bind:value={email} autocomplete="email" required aria-invalid={!!errors.email} />
					{#if errors.email}<span class="error-text">{errors.email}</span>{/if}
				</label>

				<label class="field">
					<span class="label">Password</span>
					<input
						class="input"
						type="password"
						bind:value={password}
						autocomplete="new-password"
						minlength="8"
						required
						aria-invalid={!!errors.password}
						aria-describedby="password-help"
					/>
					<span class="help" id="password-help">It goes straight to the account server. Dog Park’s site never sees it.</span>
					{#if errors.password}<span class="error-text">{errors.password}</span>{/if}
				</label>

				{#if data.mode === 'invite'}
					<label class="field">
						<span class="label">Invite code</span>
						<input class="input" bind:value={inviteCode} autocomplete="off" autocapitalize="none" spellcheck="false" required aria-invalid={!!errors.invite} />
						<span class="help">This server needs an invite code to make an account. Ask whoever runs it.</span>
						{#if errors.invite}<span class="error-text">{errors.invite}</span>{/if}
					</label>
				{:else}
					<div class="turnstile" {@attach turnstileWidget}></div>
				{/if}

				{#if data.operator}
					<TermsCheck bind:checked={agreed} error={errors.terms} onchange={() => (errors = { ...errors, terms: undefined })} />
				{/if}

				{#if errors.form}<div class="alert danger" role="alert">{errors.form}</div>{/if}

				<button class="btn block" type="submit" disabled={!hydrated || busy}>{busy ? 'Creating your account…' : 'Create account'}</button>
			</form>
			<p class="muted">
				Already have an account? <a href="/login?{new URLSearchParams(carried)}">Sign in</a>.
				{#if data.operator}Need a hand? Write to <a href="mailto:{data.operator.support}">{data.operator.support}</a>.{/if}
			</p>
		{/if}
	{/if}
</div>

<style>
	/* Turnstile's frame is 300px wide; it must not push a 360px screen sideways. */
	.turnstile {
		min-height: 65px;
		max-width: 100%;
		overflow: hidden;
	}
</style>
