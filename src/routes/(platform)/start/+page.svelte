<!--
  /start: name, address, colour, and whether the directory lists it. The address is checked as
  someone types (debounced, through /start/available) and again by the action. A plain form: it
  works before any script, and the action puts each problem by its field.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import Ask from '#lib/platform/Ask.svelte';
	import { initials, inkOn } from '#lib/platform/brand.ts';
	import { slugMessage, suggestSlug, type SlugAnswer } from '#lib/platform/start.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const sent = $derived(form?.values);
	const errors: Partial<Record<'name' | 'slug' | 'description' | 'accent' | 'form', string>> = $derived(form?.errors ?? {});

	// Seeded once from what the server sent back (or prefilled); the person edits them from there.
	// svelte-ignore state_referenced_locally
	let name = $state(sent?.name ?? '');
	// svelte-ignore state_referenced_locally
	let slug = $state(sent?.slug ?? data.prefill.slug);
	// svelte-ignore state_referenced_locally
	let slugTouched = $state(Boolean(sent?.slug ?? data.prefill.slug));
	// svelte-ignore state_referenced_locally
	let accent = $state<string>(sent?.accent ?? data.accents[0].value);
	// svelte-ignore state_referenced_locally
	let custom = $state<string>(data.accents.some((a) => a.value === sent?.accent) ? '#4f8fbf' : (sent?.accent ?? '#4f8fbf'));
	// svelte-ignore state_referenced_locally
	let usingCustom = $state(Boolean(sent?.accent) && !data.accents.some((a) => a.value === sent?.accent));
	let busy = $state(false);

	const colour = $derived(usingCustom ? custom : accent);

	/** What the live check said about `checked`; stale answers for older text are ignored. */
	let check = $state<{ slug: string; answer: SlugAnswer | null }>({ slug: '', answer: null });
	let timer: ReturnType<typeof setTimeout> | undefined;

	$effect(() => {
		const wanted = slug.trim().toLowerCase();
		clearTimeout(timer);
		if (!wanted) {
			check = { slug: '', answer: null };
			return;
		}
		timer = setTimeout(async () => {
			const res = await fetch(`/start/available?slug=${encodeURIComponent(wanted)}`).catch(() => null);
			const answer = (await res?.json().catch(() => null)) as SlugAnswer | null;
			if (slug.trim().toLowerCase() === wanted) check = { slug: wanted, answer };
		}, 250);
	});

	const live = $derived(check.slug === slug.trim().toLowerCase() ? check.answer : null);
	const liveProblem = $derived(live ? slugMessage(check.slug, live) : null);
	// The server's word stands until the field changes.
	const slugError = $derived(sent && slug === sent.slug && errors.slug ? errors.slug : liveProblem);

	function nameInput() {
		if (!slugTouched) slug = suggestSlug(name);
	}
</script>

<svelte:head>
	<title>Start a community · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="start">
	<header class="head">
		<span class="tag">Start a community</span>
		<h1>Give it a name and an address</h1>
		<p class="muted">You can change the name, description and color later. The address stays.</p>
	</header>

	{#if data.atAllowance}
		<div class="alert" role="note">
			<strong>You have started {data.atAllowance.length === 1 ? 'one community' : `${data.atAllowance.length} communities`}</strong> ({data.atAllowance.join(', ')}), and one person can
			start {data.perPerson}. One you deleted counts for another 30 days. To start more, <Ask />. Addresses are
			never reused, so this keeps them from being taken up.
		</div>
	{/if}

	<div class="layout">
		<form
			method="POST"
			class="panel stack"
			style="--gap: 22px"
			novalidate
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update({ reset: false });
					busy = false;
				};
			}}
		>
			{#if errors.form}<p class="alert danger" role="alert">{errors.form}</p>{/if}

			<label class="field">
				<span class="label">Name</span>
				<input
					class="input"
					name="name"
					bind:value={name}
					oninput={nameInput}
					maxlength="60"
					required
					placeholder="Lakefront Runners"
					aria-invalid={Boolean(errors.name)}
					aria-describedby={errors.name ? 'name-error' : undefined}
				/>
				{#if errors.name}<span class="error-text" id="name-error">{errors.name}</span>{/if}
			</label>

			<div class="field">
				<label class="label" for="slug">Address</label>
				<div class="addr" class:bad={Boolean(slugError)} class:good={live?.ok === true}>
					<input
						id="slug"
						name="slug"
						placeholder="yourclub"
						bind:value={slug}
						oninput={() => (slugTouched = true)}
						maxlength="30"
						required
						autocomplete="off"
						autocapitalize="none"
						spellcheck="false"
						aria-invalid={Boolean(slugError)}
						aria-describedby="slug-suffix slug-status"
					/>
					<span class="suffix" id="slug-suffix">.{data.platformHost}</span>
				</div>
				<span id="slug-status" aria-live="polite">
					{#if slugError}
						<span class="error-text">{slugError}</span>
					{:else if live?.ok}
						<span class="ok-text">Free to take</span>
					{:else}
						<span class="help">3 to 30 lowercase letters, numbers and hyphens.</span>
					{/if}
				</span>
			</div>

			<label class="field">
				<span class="label">Description <span class="muted">(optional)</span></span>
				<textarea class="textarea" name="description" maxlength="300" aria-invalid={Boolean(errors.description)}
					>{sent?.description ?? ''}</textarea
				>
				{#if errors.description}<span class="error-text">{errors.description}</span>{:else}<span class="help"
						>One or two sentences for people deciding whether to join.</span
					>{/if}
			</label>

			<fieldset class="field colours">
				<legend class="label">Color</legend>
				<div class="swatches">
					{#each data.accents as option (option.value)}
						<label class="swatch" style:--c={option.value}>
							<input
								type="radio"
								name="accent"
								value={option.value}
								checked={!usingCustom && accent === option.value}
								onchange={() => {
									accent = option.value;
									usingCustom = false;
								}}
							/>
							<span class="sr-only">{option.name}</span>
						</label>
					{/each}
					<label class="picker">
						<input type="radio" name="accent" value="custom" class="sr-only" checked={usingCustom} onchange={() => (usingCustom = true)} />
						<input type="color" name="custom" bind:value={custom} aria-label="Another color" oninput={() => (usingCustom = true)} />
						<span>Other</span>
					</label>
				</div>
				{#if errors.accent}<span class="error-text">{errors.accent}</span>{/if}
			</fieldset>

			<label class="check">
				<input type="checkbox" name="listed" defaultChecked={sent?.listed ?? false} />
				<span>
					<strong>Show it in the directory</strong><br />
					<span class="help">Anyone can then find it at Communities. Unlisted, it opens only for people who have the address.</span>
				</span>
			</label>

			<button class="btn block" type="submit" disabled={busy}>{busy ? 'Starting…' : 'Start the community'}</button>
		</form>

		<aside class="preview" aria-label="Preview">
			<p class="small muted">How it will look</p>
			<div class="card">
				<span class="mark" style:background={colour} style:color={inkOn(colour)}>{initials(name || 'Your club')}</span>
				<div class="stack" style="--gap: 2px; min-width: 0">
					<strong class="pname">{name || 'Your community'}</strong>
					<span class="address small"><b>{slug || 'yourclub'}</b>.{data.platformHost}</span>
				</div>
			</div>
			<div class="bar" style:background={colour}></div>
			<p class="small muted">Add your own icon once it is made.</p>
		</aside>
	</div>
</div>

<style>
	.start {
		display: flex;
		flex-direction: column;
		gap: 24px;
		max-width: 64rem;
		margin: 0 auto;
		padding: calc(var(--site-nav) + clamp(24px, 4vw, 48px)) 16px 72px;
	}

	.head {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.head h1 {
		font-size: clamp(1.9rem, 4.5vw, 2.8rem);
		letter-spacing: -0.03em;
	}

	.layout {
		display: grid;
		gap: 24px;
		align-items: start;
	}

	@media (min-width: 860px) {
		.layout {
			grid-template-columns: minmax(0, 1fr) 18rem;
		}

		.preview {
			position: sticky;
			top: calc(var(--site-nav) + 24px);
		}
	}

	.panel {
		padding: clamp(18px, 3vw, 28px);
		border-radius: var(--radius-lg);
	}

	.addr {
		display: flex;
		align-items: center;
		min-height: 48px;
		padding: 0 12px;
		border: 1px solid var(--control);
		border-radius: 10px;
		background: var(--surface);
		font-family: var(--mono);
	}

	.addr:focus-within {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}

	.addr.bad {
		border: 2px solid var(--danger);
	}

	.addr.good {
		border: 2px solid var(--accent-strong);
	}

	.addr input {
		flex: 0 1 auto;
		field-sizing: content;
		min-width: 4ch;
		max-width: 100%;
		min-height: 44px;
		border: 0;
		padding: 0;
		background: none;
		color: var(--accent-strong);
		font: 700 16px var(--mono);
	}

	.addr input:focus {
		outline: none;
	}

	.suffix {
		color: var(--ink-soft);
		overflow-wrap: anywhere;
	}

	.ok-text {
		color: var(--accent-strong);
		font-size: 0.875rem;
		font-weight: 600;
	}

	.colours {
		margin: 0;
		padding: 0;
		border: 0;
	}

	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}

	.swatch {
		position: relative;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: var(--c);
		cursor: pointer;
	}

	.swatch input {
		position: absolute;
		inset: 0;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}

	.swatch:has(input:checked),
	.picker:has(input[type='radio']:checked) {
		outline: 3px solid var(--ink);
		outline-offset: 3px;
	}

	.swatch:has(input:focus-visible) {
		outline: 3px solid var(--focus);
		outline-offset: 3px;
	}

	.picker {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 0 12px 0 4px;
		border: 1px solid var(--control);
		border-radius: 999px;
		font-weight: 600;
		cursor: pointer;
	}

	.picker input[type='color'] {
		width: 36px;
		height: 36px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		cursor: pointer;
	}

	.picker:focus-within {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}

	.preview {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.card {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 16px;
		border: 1px solid var(--line);
		border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		background: var(--surface);
	}

	.bar {
		height: 10px;
		margin-top: -10px;
		border-radius: 0 0 8px 8px;
	}

	.mark {
		display: grid;
		place-items: center;
		flex: none;
		width: 52px;
		height: 52px;
		border-radius: 15px;
		font: 700 19px var(--display);
	}

	.pname {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: 700 1.1rem var(--display);
	}
</style>
