<!--
  /manage/<slug>: running a community. While it is being made, its progress (Progress.svelte).
  Once made: people asking for an account, details, icon, usage, custom domain, and deleting it, each a plain form, with a list
  of sections to jump between.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import ActionMessage from '#lib/components/admin/ActionMessage.svelte';
	import CommunityMark from '#lib/platform/CommunityMark.svelte';
	import Domains from '#lib/platform/manage/Domains.svelte';
	import Progress from '#lib/platform/manage/Progress.svelte';
	import Usage from '#lib/platform/manage/Usage.svelte';
	import RequestList from '#lib/platform/RequestList.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const c = $derived(data.community);
	const subdomain = $derived(`${c.slug}.${data.platformHost}`);

	type Details = { name: string; description: string; accent: string; listed: boolean };
	const detailsForm = $derived(form?.action === 'details' ? form : null);
	const details: Details = $derived(detailsForm && 'values' in detailsForm && detailsForm.values ? detailsForm.values : c);
	const detailErrors: Partial<Record<'name' | 'description' | 'accent', string>> = $derived(
		detailsForm && 'errors' in detailsForm ? (detailsForm.errors ?? {}) : {}
	);
	const iconForm = $derived(form?.action === 'icon' ? form : null);
	const domainResult = $derived(form?.action === 'domain' || form?.action === 'handles' ? form : null);
	const deleteError = $derived(form?.action === 'delete' && 'error' in form ? form.error : null);
	const advance = $derived(form?.action === 'advance' ? form.result : null);

	/** Which color is chosen: one of ours, or `custom` for the picker's. Back to the saved one whenever that changes. */
	let picked = $derived((data.accents ?? []).some((a) => a.value === details.accent) ? details.accent : 'custom');
</script>

<svelte:head>
	<title>{c.name} · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="manage">
	<header class="top">
		<CommunityMark slug={c.slug} name={c.name} accent={c.accent} iconVersion={data.mode === 'running' ? c.iconVersion : 0} size={64} />
		<div class="stack" style="--gap: 4px; min-width: 0">
			<h1>{c.name}</h1>
			<p class="address"><b>{c.slug}</b>.{data.platformHost}</p>
		</div>
		{#if data.mode === 'running' && c.status === 'active'}
			<a class="btn" href={c.origin}>Open the app</a>
		{/if}
	</header>

	{#if data.mode === 'provisioning'}
		<section class="panel">
			<h2>Setting up {c.name}</h2>
			<p class="muted">Only you can see it until it is ready.</p>
			<Progress name={c.name} host={subdomain} step={data.step} failed={data.failed} result={advance} />
		</section>
	{:else}
		{#if c.status === 'suspended'}
			<p class="alert danger" role="note">
				A site admin has suspended {c.name}. Its address shows a notice instead of the app. Nothing in it has been deleted.
			</p>
		{/if}

		<div class="layout">
			<nav class="toc" aria-label="Sections">
				{#if data.requests}<a href="#requests">Requests{data.requests.length ? ` (${data.requests.length})` : ''}</a>{/if}
				<a href="#details">Details</a>
				<a href="#icon">Icon</a>
				<a href="#usage">Usage</a>
				<a href="#domain">Domain</a>
				<a href="#delete">Delete</a>
			</nav>

			<div class="sections">
				{#if data.requests}
					<section id="requests" class="panel" aria-labelledby="requests-h">
						<h2 id="requests-h">Requests for an account</h2>
						<p class="muted">
							Because of spam, people connecting from another country have to ask for an account, and you decide. Say yes to people you
							know or can place: their account works in every community on Dog Park. They join {c.name} the way anyone does.
						</p>
						<ActionMessage form={form?.action === 'requests' ? form : null} action="requests" />
						{#if data.requests.length}
							<RequestList requests={data.requests} />
						{:else}
							<p>Nobody is waiting.</p>
						{/if}
					</section>
				{/if}

				<section id="details" class="panel" aria-labelledby="details-h">
					<h2 id="details-h">Details</h2>
					<form method="POST" action="?/details" class="stack" style="--gap: 18px" use:enhance={() => async ({ update }) => update({ reset: false })}>
						{#if detailsForm && 'saved' in detailsForm}<p class="alert ok" role="status">Saved. The app shows it on its next load.</p>{/if}
						<label class="field">
							<span class="label">Name</span>
							<input class="input" name="name" defaultValue={details.name} maxlength="60" required aria-invalid={Boolean(detailErrors.name)} />
							{#if detailErrors.name}<span class="error-text">{detailErrors.name}</span>{/if}
						</label>
						<label class="field">
							<span class="label">Description</span>
							<textarea class="textarea" name="description" maxlength="300" aria-invalid={Boolean(detailErrors.description)}>{details.description}</textarea>
							{#if detailErrors.description}<span class="error-text">{detailErrors.description}</span>{:else}<span class="help">Up to 300 characters.</span>{/if}
						</label>
						<fieldset class="field colours">
							<legend class="label">Color</legend>
							<div class="swatches">
								{#each data.accents as option (option.value)}
									<label class="swatch" style:--c={option.value}>
										<input type="radio" name="accent" value={option.value} checked={picked === option.value} onchange={() => (picked = option.value)} />
										<span class="sr-only">{option.name}</span>
									</label>
								{/each}
								<label class="picker">
									<input
										type="radio"
										name="accent"
										value="custom"
										class="sr-only"
										checked={picked === 'custom'}
										onchange={() => (picked = 'custom')}
									/>
									<input type="color" name="custom" defaultValue={details.accent} aria-label="Another color" oninput={() => (picked = 'custom')} />
									<span>Other</span>
								</label>
							</div>
							{#if detailErrors.accent}<span class="error-text">{detailErrors.accent}</span>{/if}
						</fieldset>
						<label class="check">
							<input type="checkbox" name="listed" defaultChecked={details.listed} />
							<span>
								<strong>Show it in the directory</strong><br />
								<span class="help">Listed communities appear at Communities on Dog Park, and publish their name and listed groups for other apps to find.</span>
							</span>
						</label>
						<div class="row"><button class="btn" type="submit">Save details</button></div>
					</form>
				</section>

				<section id="icon" class="panel" aria-labelledby="icon-h">
					<h2 id="icon-h">Icon</h2>
					<p class="muted">Shown on people's home screens and in the app. A square image works best; we crop it to a square from the middle.</p>
					{#if iconForm && 'error' in iconForm}<p class="alert danger" role="alert">{iconForm.error}</p>{/if}
					{#if iconForm && 'saved' in iconForm}<p class="alert ok" role="status">Icon saved.</p>{/if}
					{#if iconForm && 'removed' in iconForm}<p class="alert ok" role="status">Icon removed. The app shows its initials instead.</p>{/if}
					<div class="icon-row">
						<CommunityMark slug={c.slug} name={c.name} accent={c.accent} iconVersion={c.iconVersion} size={96} />
						<div class="stack" style="--gap: 10px">
							<form method="POST" action="?/icon" enctype="multipart/form-data" class="stack" style="--gap: 10px" use:enhance>
								<label class="field">
									<span class="label">{c.iconVersion ? 'Replace the icon' : 'Upload an icon'}</span>
									<input class="file" type="file" name="icon" accept="image/png,image/jpeg,image/webp" required />
									<span class="help">PNG, JPEG or WebP, up to 5 MB.</span>
								</label>
								<div class="row"><button class="btn" type="submit">Upload</button></div>
							</form>
							{#if c.iconVersion}
								<form method="POST" action="?/removeIcon" use:enhance>
									<button class="link-btn" type="submit">Remove the icon</button>
								</form>
							{/if}
						</div>
					</div>
				</section>

				<section id="usage" class="panel" aria-labelledby="usage-h">
					<h2 id="usage-h">Usage</h2>
					<Usage limits={data.limits} usage={data.usage} warningRatio={data.warningRatio} />
				</section>

				<section id="domain" class="panel" aria-labelledby="domain-h">
					<h2 id="domain-h">Your own domain</h2>
					<Domains
						{subdomain}
						domains={data.domains}
						enabled={data.domainsEnabled}
						allowed={data.limits.customDomains}
						result={domainResult}
					/>
				</section>

				<section id="delete" class="panel danger-zone" aria-labelledby="delete-h">
					<h2 id="delete-h">Delete {c.name}</h2>
					<div class="cols">
						<div>
							<h3>Deleted</h3>
							<ul>
								<li>The app at <span class="mono">{subdomain}</span>{data.domains.length ? ' and your own domain' : ''}</li>
								<li>Its name, description, color and icon</li>
								<li>Its place in the directory</li>
								<li>The list of which groups belong to it</li>
							</ul>
						</div>
						<div>
							<h3>Not deleted</h3>
							<ul>
								<li>The groups themselves, with their members, posts and events. Members can still add them to another community's app.</li>
								<li>People's accounts and their encrypted chats</li>
							</ul>
						</div>
					</div>
					<p>The address <span class="mono">{c.slug}</span> is never given to anyone else, and this cannot be undone.</p>
					<details class="confirm" open={Boolean(deleteError)}>
						<summary>Delete this community</summary>
						<form method="POST" action="?/delete" class="stack" style="--gap: 12px">
							{#if deleteError}<p class="alert danger" role="alert">{deleteError}</p>{/if}
							<label class="field">
								<span class="label">Type <span class="mono">{c.slug}</span> to confirm</span>
								<input class="input" name="confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required />
							</label>
							<div class="row"><button class="btn danger" type="submit">Delete {c.name}</button></div>
						</form>
					</details>
				</section>
			</div>
		</div>
	{/if}
</div>

<style>
	.manage {
		display: flex;
		flex-direction: column;
		gap: 24px;
		max-width: 64rem;
		margin: 0 auto;
		padding: calc(var(--site-nav) + clamp(24px, 4vw, 40px)) 16px 72px;
	}

	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 16px;
	}

	.top h1 {
		font-size: clamp(1.6rem, 4vw, 2.2rem);
		letter-spacing: -0.02em;
		overflow-wrap: anywhere;
	}

	.top .btn {
		margin-left: auto;
	}

	.panel {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: clamp(18px, 3vw, 28px);
		border-radius: var(--radius-lg);
	}

	.layout {
		display: grid;
		gap: 24px;
		align-items: start;
	}

	.toc {
		display: flex;
		gap: 4px;
		overflow-x: auto;
		margin: 0 -16px;
		padding: 0 16px;
	}

	.toc a {
		display: inline-flex;
		align-items: center;
		flex: none;
		min-height: 44px;
		padding: 0 14px;
		border-radius: 999px;
		background: var(--surface-alt);
		color: var(--ink);
		font-weight: 600;
		text-decoration: none;
	}

	@media (min-width: 860px) {
		.layout {
			grid-template-columns: 11rem minmax(0, 1fr);
		}

		.toc {
			position: sticky;
			top: calc(var(--site-nav) + 24px);
			flex-direction: column;
			margin: 0;
			padding: 0;
		}

		.toc a {
			background: none;
		}

		.toc a:hover {
			background: var(--surface-alt);
		}
	}

	.sections {
		display: flex;
		flex-direction: column;
		gap: 20px;
		min-width: 0;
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

	.swatch:has(input:focus-visible),
	.picker:focus-within {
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

	.icon-row {
		display: flex;
		flex-wrap: wrap;
		gap: 20px;
		align-items: flex-start;
	}

	.icon-row > .stack {
		flex: 1 1 14rem;
		min-width: 0;
	}

	.file {
		width: 100%;
		min-height: 44px;
		font: inherit;
	}

	.danger-zone {
		border-color: color-mix(in srgb, var(--danger) 40%, var(--line));
	}

	.cols {
		display: grid;
		gap: 16px;
	}

	@media (min-width: 640px) {
		.cols {
			grid-template-columns: 1fr 1fr;
		}
	}

	.cols ul {
		margin: 6px 0 0;
		padding-left: 1.2em;
	}

	.confirm summary {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		color: var(--danger);
		font-weight: 700;
		cursor: pointer;
	}

	.confirm form {
		margin-top: 8px;
	}
</style>
