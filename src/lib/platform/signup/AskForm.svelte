<!--
  Asking for an account, for someone whose address is in a country sign-up is not open to: who they
  are, for the people who run the community to decide on. It makes no account and takes no password.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import TermsCheck from '#lib/platform/TermsCheck.svelte';
	import Turnstile from './Turnstile.svelte';

	interface Props {
		/** Where they go afterwards, as this page's address has it: posting keeps it there. */
		carried: Record<string, string>;
		siteKey: string;
		/** Who decides: "the people who run Bonfire". */
		whoDecides: string;
		/** The community's name, or null on the platform itself. */
		community: string | null;
		/** Whether an answer can be mailed; with none, they come back to their link. */
		mail: boolean;
		terms: string | null;
		limits: { name: number; note: number };
		/** What the server said about the last try. */
		form: { fields?: Partial<Record<'name' | 'email' | 'note', string>>; error?: string; values?: { name: string; email: string; note: string } } | null;
	}

	let { carried, siteKey, whoDecides, community, mail, terms, limits, form }: Props = $props();

	let token = $state('');
	let agreed = $state(false);
	let busy = $state(false);
	let problem = $state('');
	let termsError = $state('');
	let widget: Turnstile;

	const errors = $derived(form?.fields ?? {});
	const message = $derived(problem || form?.error || '');
</script>

<form
	method="POST"
	action="?/ask&{new URLSearchParams(carried)}"
	class="panel stack"
	use:enhance={({ cancel }) => {
		problem = token ? '' : 'Finish the check that you are a person first.';
		termsError = terms && !agreed ? 'Check this box to ask for an account.' : '';
		if (problem || termsError) return cancel();
		busy = true;
		return async ({ update }) => {
			await update({ reset: false });
			busy = false;
			widget?.reset();
		};
	}}
>
	<label class="field">
		<span class="label">Your name</span>
		<input class="input" name="name" autocomplete="name" maxlength={limits.name} defaultValue={form?.values?.name ?? ''} required aria-invalid={!!errors.name} />
		{#if errors.name}<span class="error-text">{errors.name}</span>{/if}
	</label>

	{#if mail}
		<label class="field">
			<span class="label">Email</span>
			<input class="input" type="email" name="email" autocomplete="email" defaultValue={form?.values?.email ?? ''} required aria-invalid={!!errors.email} aria-describedby="ask-email-help" />
			<span class="help" id="ask-email-help">Only for telling you when they say yes. They do not see it, and we delete it once they have answered.</span>
			{#if errors.email}<span class="error-text">{errors.email}</span>{/if}
		</label>
	{/if}

	<label class="field">
		<span class="label">Who are you?</span>
		<textarea class="textarea" name="note" rows="4" maxlength={limits.note} required aria-invalid={!!errors.note} aria-describedby="ask-note-help">{form?.values?.note ?? ''}</textarea>
		<span class="help" id="ask-note-help">
			{community ? `Say why you want to join ${community}, and who you know there.` : 'Say why you want an account, and which community you want to join.'}
		</span>
		{#if errors.note}<span class="error-text">{errors.note}</span>{/if}
	</label>

	<Turnstile {siteKey} bind:token bind:this={widget} onerror={(text) => (problem = text)} />
	<input type="hidden" name="token" value={token} />

	{#if terms}
		<input type="hidden" name="terms" value={agreed ? terms : ''} />
		<TermsCheck bind:checked={agreed} error={termsError || undefined} onchange={() => (termsError = '')} />
	{/if}

	{#if message}<div class="alert danger" role="alert">{message}</div>{/if}

	<button class="btn block" type="submit" disabled={busy}>{busy ? 'Asking…' : 'Ask for an account'}</button>
	<p class="muted small">{whoDecides[0]?.toUpperCase()}{whoDecides.slice(1)} see your name, your country and what you wrote. If they do not answer, we delete it all after 30 days.</p>
</form>
