<!--
  A community being made: its steps, and the provisioner run from here (`?/advance`). With script it
  starts by itself and repeats while another run holds the lease; a reload picks up where the
  server says it is. Without script, one button runs it. A failure says which step and offers
  "Try again", which resumes from that step.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';

	type Step = 'made' | 'group_created' | 'handle_set' | 'active';
	type Result = { state: 'active' | 'busy' | 'suspended' } | { state: 'failed'; step: Step };

	interface Props {
		name: string;
		host: string;
		step: Step;
		failed: boolean;
		result: Result | null;
	}

	let { name, host, step, failed, result }: Props = $props();

	const ORDER: Step[] = ['made', 'group_created', 'handle_set', 'active'];
	const STEPS = [
		{ after: 'made', label: 'Address reserved' },
		{ after: 'group_created', label: 'Home group made' },
		{ after: 'handle_set', label: 'Address connected' },
		{ after: 'active', label: 'Ready to open' }
	] as const;
	const FAILED: Record<Step, string> = $derived({
		made: `We could not make ${name}'s home group, where its members and roles live.`,
		group_created: `We could not connect the address ${host} to the home group.`,
		handle_set: `We could not publish ${name}'s details.`,
		active: 'Something went wrong at the last moment.'
	});

	let running = $state(false);
	let form = $state<HTMLFormElement>();

	const failedAt = $derived(result?.state === 'failed' ? result.step : failed ? step : null);
	const done = (after: Step) => ORDER.indexOf(step) >= ORDER.indexOf(after);
	const current = (after: Step) => !done(after) && ORDER.indexOf(after) === ORDER.indexOf(step) + 1;

	onMount(() => {
		if (!failed) form?.requestSubmit();
	});
</script>

<div class="progress stack" style="--gap: 20px">
	<ol class="steps">
		{#each STEPS as s (s.after)}
			{@const state = done(s.after) ? 'done' : failedAt && current(s.after) ? 'failed' : current(s.after) ? 'now' : 'later'}
			<li class={state}>
				<span class="dot" aria-hidden="true">{state === 'done' ? '✓' : state === 'failed' ? '!' : ''}</span>
				<span>{s.label}</span>
				<span class="sr-only">{{ done: '(done)', failed: '(did not work)', now: '(in progress)', later: '' }[state]}</span>
			</li>
		{/each}
	</ol>

	<div aria-live="polite">
		{#if failedAt}
			<div class="alert danger" role="alert">
				<p><strong>{FAILED[failedAt]}</strong></p>
				<p>Everything before that step is kept. Trying again carries on from there.</p>
			</div>
		{:else if result?.state === 'suspended'}
			<p class="alert">A site admin has suspended {name}, so it cannot be finished now. Nothing has been deleted.</p>
		{:else if running || result?.state === 'busy'}
			<p class="muted">Setting up {name}. This usually takes a few seconds.</p>
		{/if}
	</div>

	<form
		bind:this={form}
		method="POST"
		action="?/advance"
		use:enhance={() => {
			running = true;
			return async ({ result: r, update }) => {
				await update({ reset: false, invalidateAll: false });
				const answer = r.type === 'success' ? (r.data?.result as Result | undefined) : undefined;
				if (answer?.state === 'busy') {
					// Another run holds the lease (another tab, or the background sweep): ask again shortly.
					setTimeout(() => form?.requestSubmit(), 3000);
					return;
				}
				running = false;
				await invalidateAll();
			};
		}}
	>
		{#if failedAt}
			<button class="btn" type="submit" disabled={running}>{running ? 'Trying again…' : 'Try again'}</button>
		{:else}
			<noscript><button class="btn" type="submit">Finish setting it up</button></noscript>
		{/if}
	</form>
</div>

<style>
	.steps {
		display: flex;
		flex-direction: column;
		gap: 0;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.steps li {
		position: relative;
		display: flex;
		align-items: center;
		gap: 14px;
		min-height: 52px;
		font-weight: 600;
	}

	/* The line joining one step to the next. */
	.steps li:not(:last-child)::after {
		content: '';
		position: absolute;
		left: 15px;
		top: 40px;
		height: 24px;
		border-left: 2px solid var(--line);
	}

	.dot {
		display: grid;
		place-items: center;
		flex: none;
		width: 32px;
		height: 32px;
		border: 2px solid var(--control);
		border-radius: 50%;
		background: var(--surface);
		font-size: 0.9rem;
	}

	.done .dot {
		border-color: var(--accent-strong);
		background: var(--accent-strong);
		color: var(--on-accent);
	}

	.now .dot {
		border-color: var(--accent-strong);
		border-style: dashed;
	}

	@media (prefers-reduced-motion: no-preference) {
		.now .dot {
			animation: turn 2.4s linear infinite;
		}
	}

	@keyframes turn {
		to {
			transform: rotate(360deg);
		}
	}

	.failed .dot {
		border-color: var(--danger);
		background: var(--danger);
		color: var(--surface);
	}

	.later {
		color: var(--ink-soft);
		font-weight: 400;
	}
</style>
