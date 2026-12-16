<!--
  /account: who you are on Dog Park (the same in every community), your handle, where you are
  signed in, and the ways out. Plain forms; the picture upload is enhanced to shrink large photos first.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import AvatarUploader from '#lib/components/member/AvatarUploader.svelte';
	import Confirm from '#lib/components/admin/Confirm.svelte';
	import CommunityMark from '#lib/platform/CommunityMark.svelte';
	import HandleSection from './HandleSection.svelte';
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import { signOutForgettingPush } from '#lib/components/site/sign-out.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const values: { name: string; bio: string } = $derived(form?.action === 'profile' && 'values' in form ? (form.values ?? data.account) : data.account);
	const errors: { name?: string; bio?: string } = $derived(form?.action === 'profile' && 'errors' in form ? (form.errors ?? {}) : {});
	const others = $derived(data.sessions.filter((s) => !s.current));
</script>

<svelte:head>
	<title>Your account · Dog Park</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="page stack" style="--gap: 32px">
	<header class="stack" style="--gap: 4px">
		<h1>Your account</h1>
		<p class="muted">
			Signed in as <span class="mono">{data.account.handle ?? data.account.did}</span>.
			Your name, picture and bio are public, and the same in every community on Dog Park.
		</p>
	</header>

	{#if data.deleted}
		<p class="alert ok" role="status">{data.deleted} is deleted. Its groups are still there for their members.</p>
	{/if}

	<HandleSection
		view={data.handle}
		result={data.handleResult}
		error={form?.action === 'handle' && 'error' in form ? (form.error ?? null) : null}
		released={form?.action === 'handle' && 'released' in form ? (form.released ?? null) : null}
	/>

	<section class="stack" aria-labelledby="made-heading">
		<h2 id="made-heading">Communities you started</h2>
		{#if data.made.length}
			<ul class="made">
				{#each data.made as c (c.slug)}
					<li class="panel">
						<CommunityMark slug={c.slug} name={c.name} accent={c.accent} iconVersion={c.status === 'provisioning' ? 0 : c.iconVersion} size={44} />
						<div class="stack" style="--gap: 2px; min-width: 0">
							<a href="/manage/{c.slug}"><strong>{c.name}</strong></a>
							<span class="muted small mono">{c.host}</span>
						</div>
						{#if c.status !== 'active'}
							<span class="pill {c.status === 'suspended' ? 'danger' : 'warn'}">{c.status === 'suspended' ? 'Suspended' : 'Not finished'}</span>
						{/if}
					</li>
				{/each}
			</ul>
			<p class="help">Communities you help run but did not start are reached from their own app.</p>
		{:else}
			<p class="muted">None yet. <a href="/start">Start a community</a></p>
		{/if}
	</section>

	<section class="stack" aria-labelledby="profile-heading">
		<h2 id="profile-heading">Name and bio</h2>
		<form method="POST" action="?/profile" class="panel stack" use:enhance>
			{#if form?.action === 'profile' && 'saved' in form}
				<p class="alert ok" role="status">Saved. Communities show it on your next visit.</p>
			{/if}
			<label class="field">
				<span class="label">Name</span>
				<input class="input" name="name" defaultValue={values.name} maxlength={data.limits.name} required aria-invalid={Boolean(errors.name)} />
				{#if errors.name}<span class="error-text">{errors.name}</span>{/if}
			</label>
			<label class="field">
				<span class="label">Bio</span>
				<textarea class="textarea" name="bio" maxlength={data.limits.bio} aria-invalid={Boolean(errors.bio)}>{values.bio}</textarea>
				{#if errors.bio}<span class="error-text">{errors.bio}</span>{:else}<span class="help">Up to {data.limits.bio} characters.</span>{/if}
			</label>
			<div class="row"><button class="btn" type="submit">Save</button></div>
		</form>
	</section>

	<section class="stack" aria-labelledby="picture-heading">
		<h2 id="picture-heading">Picture</h2>
		<div class="panel">
			<AvatarUploader
				owner={data.account}
				error={form?.action === 'avatar' && 'error' in form ? form.error : null}
				saved={form?.action === 'avatar' && 'saved' in form}
				removed={form?.action === 'avatar' && 'removed' in form}
			/>
		</div>
	</section>

	<section class="stack" aria-labelledby="email-heading">
		<h2 id="email-heading">Email</h2>
		<div class="panel stack">
			{#if !data.account.email}
				<p>Your server did not share an email address with Dog Park.</p>
			{:else if data.account.emailVerified}
				<p><span class="mono">{data.account.email}</span> is confirmed.</p>
			{:else}
				<p><span class="mono">{data.account.email}</span> is not confirmed yet.</p>
				<div class="row">
					<a class="btn" href="/auth/verify-email?returnTo=%2Faccount">Confirm it</a>
					<form method="POST" action="?/recheck"><button class="btn ghost" type="submit">I confirmed it: check again</button></form>
				</div>
			{/if}
		</div>
	</section>

	<section class="stack" aria-labelledby="sessions-heading">
		<h2 id="sessions-heading">Where you are signed in</h2>
		{#if form?.action === 'sessions' && 'error' in form}<p class="alert danger" role="alert">{form.error}</p>{/if}
		<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
			{#each data.sessions as session (session.id)}
				<li class="panel row" style="justify-content: space-between">
					<div class="stack" style="--gap: 2px; min-width: 0">
						<strong>{session.place}{session.current ? ' (this browser)' : ''}</strong>
						<span class="muted small mono">{session.host}</span>
						<span class="muted small">Last used {fmtDateTime(session.lastSeenAt)}</span>
					</div>
					{#if !session.current}
						<form method="POST" action="?/endSession">
							<input type="hidden" name="session" value={session.id} />
							<button class="btn ghost" type="submit">Sign out</button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
		<div class="row">
			<form method="POST" action="/logout" onsubmit={signOutForgettingPush}>
				<button class="btn ghost" type="submit">Sign out of this browser</button>
			</form>
			{#if others.length}
				<form method="POST" action="/logout/everywhere" onsubmit={signOutForgettingPush}>
					<button class="btn danger" type="submit">Sign out everywhere</button>
				</form>
			{/if}
		</div>
		<p class="help">Signing out everywhere also ends Dog Park’s permission to act for you at your account’s server.</p>
	</section>

	<section class="stack" aria-labelledby="delete-heading">
		<h2 id="delete-heading">Delete your data here</h2>
		<Confirm label="Delete what Dog Park keeps about me" tone="danger" open={form?.action === 'delete'}>
			<form method="POST" action="?/delete" class="stack">
				<p>
					This deletes what Dog Park keeps about you: your name, bio, picture, sessions, notifications,
					push devices and chat key backup, and signs you out everywhere. Without the backup, your old
					encrypted chats can never be read on a new device. Your atproto account stays, and the
					groups you are in keep what you posted: to take that down, delete your posts and leave the groups first.
				</p>
				{#if form?.action === 'delete' && 'error' in form}<p class="alert danger" role="alert">{form.error}</p>{/if}
				<label class="field">
					<span class="label">Type <span class="mono">{data.account.handle ?? data.account.did}</span> to confirm</span>
					<input class="input" name="confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required />
				</label>
				<div class="row"><button class="btn danger" type="submit">Delete my data</button></div>
			</form>
		</Confirm>
	</section>
</div>

<style>
	.made {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.made li {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.made .pill {
		margin-left: auto;
	}

	.made a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		color: var(--ink);
	}
</style>
