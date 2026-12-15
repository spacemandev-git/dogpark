<!--
  /account's "Your handle": the handle and whether it still works, a name on each community's own
  domain the person can take (with what it would be and whether it is free, as they type), a name
  reserved and waiting for them to finish in their own server's settings, and the way back to a
  handle from their own server. Plain forms; the free/taken answer is the one thing script adds.
-->
<script lang="ts">
	import CommunityMark from '#lib/platform/CommunityMark.svelte';
	import CopyButton from '#lib/platform/manage/CopyButton.svelte';
	import type { HandleView } from '#lib/server/handles/view.ts';
	import type { ChangeResult } from '#lib/server/handles/change.ts';

	let {
		view,
		result,
		error,
		released
	}: { view: HandleView; result: ChangeResult | null; error: string | null; released: string | null } = $props();

	const current = $derived(view.current);

	/** What each community's name field says as the person types: the handle, and free or not. */
	let typed: Record<string, string> = $state({});
	let answers: Record<string, { ok: boolean; message: string } | undefined> = $state({});
	const timers: Record<string, ReturnType<typeof setTimeout>> = {};

	function cleaned(value: string): string {
		return value.trim().toLowerCase();
	}

	function onType(communityId: string, value: string) {
		typed[communityId] = value;
		answers[communityId] = undefined;
		clearTimeout(timers[communityId]);
		const label = cleaned(value);
		if (!label) return;
		timers[communityId] = setTimeout(async () => {
			try {
				const res = await fetch(`/account/handle/available?community=${encodeURIComponent(communityId)}&label=${encodeURIComponent(label)}`);
				if (!res.ok) return;
				const body = (await res.json()) as { ok: boolean; message: string };
				if (cleaned(typed[communityId] ?? '') === label) answers[communityId] = body;
			} catch {
				// Offline or the server is busy: the form still checks on submit.
			}
		}, 300);
	}

	// Start from the first part of their handle and their server's first domain; typing overrides.
	let backName = $derived(view.suggestedName);
	let backDomain = $derived(view.serverDomains[0] ?? '');
	const onServerHandle = $derived(Boolean(current && view.serverDomains.some((d) => current.endsWith(d))));
</script>

<section class="stack" aria-labelledby="handle-heading" id="handle">
	<h2 id="handle-heading">Your handle</h2>

	{#if result?.ok}
		<p class="alert ok" role="status">
			Your handle is now <span class="mono">{result.handle}</span>. Links to your old handle no longer work.
			Your account, posts and groups stay as they are.
		</p>
	{:else if result && result.problem === 'needs-permission'}
		<p class="alert" role="status">{result.message}</p>
	{:else if result}
		<p class="alert danger" role="alert">{result.message}</p>
	{/if}
	{#if error}<p class="alert danger" role="alert">{error}</p>{/if}
	{#if released}<p class="alert ok" role="status"><span class="mono">{released}</span> is no longer kept for you.</p>{/if}

	{#if view.works === false && current}
		<div class="alert danger stack" style="--gap: 6px" role="alert">
			<strong>Your handle <span class="mono">{current}</span> no longer works.</strong>
			{#if view.brokenBecause}<span>{view.brokenBecause}</span>{/if}
			<span>
				Links to it do not open, and some apps show your account as having no handle. Your account, posts and
				groups are fine. Pick another handle below.
			</span>
		</div>
	{/if}

	<div class="panel stack" style="--gap: 6px">
		<span class="muted small">Your handle is</span>
		<span class="mono current">{current ?? 'not set'}</span>
		<span class="help">It is your name across atproto apps, such as Bluesky, as well as on Dog Park.</span>
	</div>

	{#if view.options.length}
		<h3>A handle on your community’s domain</h3>
		<ul class="options">
			{#each view.options as o (o.communityId)}
				{@const label = cleaned(typed[o.communityId] ?? '')}
				{@const answer = answers[o.communityId]}
				<li class="panel stack" style="--gap: 14px">
					<div class="who">
						<CommunityMark slug={o.slug} name={o.name} accent={o.accent} iconVersion={o.iconVersion} size={40} />
						<div class="stack" style="--gap: 0; min-width: 0">
							<strong>{o.name}</strong>
							<span class="muted small mono">{o.domain}</span>
						</div>
					</div>

					{#if o.held && o.held === current}
						<p>You use <span class="mono">{o.held}</span> from {o.name}.</p>
					{:else if o.held}
						<div class="stack" style="--gap: 10px">
							<p><strong>Reserved for you: <span class="mono">{o.held}</span></strong></p>
							<p>
								It already points to your account. To finish, change your handle in your account server’s own
								settings:
							</p>
							<ol class="steps">
								<li>Open the settings for your handle. In Bluesky: Settings, then Account, then Handle, then “I have my own domain”.</li>
								<li>
									Type exactly
									<span class="copyable"><span class="mono">{o.held}</span><CopyButton value={o.held} label="the handle" /></span>
								</li>
								<li>If it asks how to verify, choose “No DNS panel” and press Verify. You do not need to upload anything: the file is already in place.</li>
								<li>Come back here and press Check it.</li>
							</ol>
							<div class="row">
								<form method="POST" action="?/checkHandle">
									<input type="hidden" name="community" value={o.communityId} />
									<button class="btn" type="submit">Check it</button>
								</form>
								<form method="POST" action="?/releaseHandle">
									<input type="hidden" name="community" value={o.communityId} />
									<button class="btn ghost" type="submit">Give it up</button>
								</form>
							</div>
						</div>
					{/if}

					{#if !o.held || o.held === current}
						<form method="POST" action="?/changeHandle" class="stack" style="--gap: 10px">
							<input type="hidden" name="community" value={o.communityId} />
							<label class="field">
								<span class="label">{o.held ? 'Use a different name' : 'Pick a name'}</span>
								<span class="name-row">
									<input
										class="input"
										name="label"
										required
										maxlength="63"
										autocomplete="off"
										autocapitalize="none"
										spellcheck="false"
										placeholder="sam"
										value={typed[o.communityId] ?? ''}
										oninput={(e) => onType(o.communityId, e.currentTarget.value)}
										aria-describedby="preview-{o.communityId}"
									/>
									<span class="mono suffix">.{o.domain}</span>
								</span>
							</label>
							<p class="small" id="preview-{o.communityId}" aria-live="polite">
								{#if label}
									Your new handle: <span class="mono">{label}.{o.domain}</span>.
									{#if answer}
										<span class={answer.ok ? 'ok-text' : 'error-text'}>{answer.message}</span>
									{/if}
								{:else}
									Letters, numbers and dashes.
								{/if}
							</p>
							<details class="changes">
								<summary>What changes</summary>
								<ul>
									<li>Links to <span class="mono">{current ?? 'your old handle'}</span> stop working.</li>
									<li>Your account, posts, groups and chats stay as they are. People who follow you still do.</li>
									<li>You keep the name while you are a member of {o.name} and it gives handles on {o.domain}.</li>
									<li>You can go back to an earlier handle at any time, below.</li>
								</ul>
							</details>
							<div class="row">
								<button class="btn" type="submit" disabled={answer ? !answer.ok : false}>Use this handle</button>
							</div>
							<p class="help">Your account server asks you to allow this one change. Dog Park cannot change your handle at any other time.</p>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted">
			None of your communities gives handles on its own domain yet. A community’s admins can turn this on in its
			settings, once it has a domain of its own.
		</p>
	{/if}

	{#if view.serverDomains.length && !onServerHandle}
		<h3>Go back to a handle from your account server</h3>
		<form method="POST" action="?/changeHandle" class="panel stack" style="--gap: 10px">
			<label class="field">
				<span class="label">Name</span>
				<span class="name-row">
					<input
						class="input"
						name="name"
						required
						maxlength="63"
						autocomplete="off"
						autocapitalize="none"
						spellcheck="false"
						bind:value={backName}
					/>
					{#if view.serverDomains.length === 1}
						<input type="hidden" name="domain" value={backDomain} />
						<span class="mono suffix">{backDomain}</span>
					{:else}
						<select class="select" name="domain" bind:value={backDomain} aria-label="Domain">
							{#each view.serverDomains as d (d)}<option value={d}>{d}</option>{/each}
						</select>
					{/if}
				</span>
			</label>
			<p class="small">Your handle would be <span class="mono">{cleaned(backName) || 'name'}{backDomain}</span>, if nobody else has it.</p>
			<div class="row"><button class="btn ghost" type="submit">Use this handle</button></div>
			<p class="help">Any name you held on a community’s domain is let go. Links to it stop working.</p>
		</form>
	{/if}
</section>

<style>
	h3 {
		margin: 8px 0 0;
		font-size: 1.05rem;
	}

	.current {
		font-size: 1.1rem;
		font-weight: 600;
	}

	.options {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.who {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.name-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}

	.name-row .input {
		flex: 1 1 12rem;
		min-width: 0;
	}

	.name-row .select {
		flex: 0 1 auto;
		width: auto;
	}

	.suffix {
		color: var(--ink-soft);
		overflow-wrap: anywhere;
	}

	.ok-text {
		color: var(--ok, var(--ink));
		font-weight: 600;
	}

	.steps {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding-left: 1.25rem;
	}

	.copyable {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-left: 4px;
	}

	.changes summary {
		min-height: 44px;
		display: flex;
		align-items: center;
		cursor: pointer;
		font-weight: 600;
	}

	.changes ul {
		margin: 0;
		padding-left: 1.25rem;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	p {
		margin: 0;
	}
</style>
