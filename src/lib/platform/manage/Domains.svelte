<!--
  A community's own domain: the records to add, verifying, the certificate in words, making it the
  address links use, removing it, and setting up member handles on it. Plain forms throughout.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import type { CertificateState, DnsRecord } from '@dogpark/communities';
	import Ask from '../Ask.svelte';
	import DnsRecords from './DnsRecords.svelte';

	interface DomainView {
		id: string;
		host: string;
		status: 'pending' | 'verified' | 'failed';
		isPrimary: boolean;
		certStatus: CertificateState;
		certMessage: string;
		handlesReady: boolean;
		/** Member handles were turned on, whether or not they work yet. */
		handlesOn: boolean;
		records: DnsRecord[];
	}

	/** The last domain action's answer, whatever it was. */
	type Result = {
		action: 'domain' | 'handles';
		domain?: string;
		field?: 'host';
		host?: string;
		error?: string;
		added?: boolean;
		verified?: boolean;
		removed?: string;
		ready?: boolean;
		records?: DnsRecord[];
		certMessage?: string;
	} | null;

	interface Props {
		subdomain: string;
		domains: DomainView[];
		enabled: boolean;
		allowed: number;
		result: Result;
	}

	let { subdomain, domains, enabled, allowed, result }: Props = $props();

	const STATUS: Record<DomainView['status'], { text: string; tone: string }> = {
		pending: { text: 'Not verified yet', tone: 'warn' },
		verified: { text: 'Verified', tone: 'ok' },
		failed: { text: 'Stopped answering', tone: 'danger' }
	};

	const forThis = (id: string) => (result?.domain === id ? result : null);
	const canAdd = $derived(enabled && domains.length < allowed);
</script>

<div class="stack" style="--gap: 16px">
	{#if result?.removed}<p class="alert ok" role="status">{result.removed} is removed. Links use {subdomain} again.</p>{/if}

	{#each domains as d (d.id)}
		{@const r = forThis(d.id)}
		<article class="domain">
			<header class="row" style="justify-content: space-between">
				<h3 class="mono">{d.host}</h3>
				<span class="pill {STATUS[d.status].tone}">{STATUS[d.status].text}</span>
			</header>

			{#if r?.error}<p class="alert danger" role="alert">{r.error}</p>{/if}
			{#if r?.verified}<p class="alert ok" role="status">Verified. A certificate has been requested.</p>{/if}

			{#if d.status !== 'verified'}
				<p>
					{d.status === 'failed'
						? `${d.host} stopped pointing at Dog Park, so it no longer opens the app. Check these records, then verify again.`
						: 'Add these records where you bought the domain (your registrar or DNS host), then press Verify.'}
				</p>
				<DnsRecords records={d.records} />
				<div class="row">
					<form method="POST" action="?/verifyDomain" use:enhance>
						<input type="hidden" name="domain" value={d.id} />
						<button class="btn" type="submit">Verify</button>
					</form>
				</div>
			{:else}
				<dl class="facts">
					<div>
						<dt>Certificate</dt>
						<dd>{d.certMessage}</dd>
					</div>
					<div>
						<dt>Links use</dt>
						<dd>
							{#if d.isPrimary && d.certStatus === 'issued'}
								<span class="mono">{d.host}</span>
							{:else if d.isPrimary}
								<span class="mono">{subdomain}</span> until the certificate is ready, then <span class="mono">{d.host}</span>
							{:else}
								<span class="mono">{subdomain}</span>
							{/if}
						</dd>
					</div>
				</dl>
				<div class="row">
					{#if d.certStatus !== 'issued'}
						<form method="POST" action="?/refreshCertificate" use:enhance>
							<input type="hidden" name="domain" value={d.id} />
							<button class="btn ghost" type="submit">Check the certificate</button>
						</form>
					{/if}
					{#if !d.isPrimary}
						<form method="POST" action="?/makePrimary" use:enhance>
							<input type="hidden" name="domain" value={d.id} />
							<button class="btn ghost" type="submit">Use it for links</button>
						</form>
					{/if}
				</div>

				<section class="handles" aria-label="Member handles on {d.host}">
					<h4>Member handles</h4>
					{#if d.handlesReady}
						<p>Ready. Members can have a handle like <span class="mono">name.{d.host}</span>.</p>
					{:else}
						<p>
							Members can have handles like <span class="mono">name.{d.host}</span> instead of a Dog Park one. That needs every
							name under your domain pointed at Dog Park (a wildcard record), and a certificate that covers them all.
						</p>
						{#if r?.records}
							{#if r.ready}
								<p class="alert ok" role="status">Ready.</p>
							{:else}
								<p>Add these records, then check again. {r.certMessage}</p>
								<DnsRecords records={r.records} />
							{/if}
						{/if}
						<form method="POST" action="?/setUpHandles" use:enhance>
							<input type="hidden" name="domain" value={d.id} />
							<button class="btn ghost" type="submit">{d.handlesOn || r?.records ? 'Check again' : 'Set up member handles'}</button>
						</form>
					{/if}
					{#if d.handlesOn}
						<details class="remove">
							<summary>Turn off member handles</summary>
							<form method="POST" action="?/turnOffHandles" class="stack" style="--gap: 8px" use:enhance>
								<input type="hidden" name="domain" value={d.id} />
								<p>Everyone's handle on {d.host} stops working. They keep their account and can pick another.</p>
								<button class="btn danger" type="submit">Turn off</button>
							</form>
						</details>
					{/if}
				</section>
			{/if}

			<details class="remove">
				<summary>Remove {d.host}</summary>
				<form method="POST" action="?/removeDomain" class="stack" style="--gap: 8px" use:enhance>
					<input type="hidden" name="domain" value={d.id} />
					<p>
						The app stops answering at {d.host} and links go back to <span class="mono">{subdomain}</span>. Nothing in the
						community is deleted.{d.handlesReady ? ' Member handles on it stop working.' : ''}
					</p>
					<button class="btn danger" type="submit">Remove the domain</button>
				</form>
			</details>
		</article>
	{/each}

	{#if !enabled && domains.length === 0}
		<p class="muted">Custom domains are not available on this server.</p>
	{:else if allowed === 0}
		<p class="muted">This community cannot add a domain of its own. If it should, <Ask />.</p>
	{:else if canAdd}
		{#if domains.length === 0}
			<p>
				The app can answer at a domain you own, like <span class="mono">club.example.com</span>, as well as at
				<span class="mono">{subdomain}</span>. You add records where you bought the domain: a TXT record that shows it
				is yours, and one that points it at Dog Park. Leave them in place for as long as you use it: a domain
				that stops pointing at us stops opening the app after a few days, and links go back to
				<span class="mono">{subdomain}</span>.
			</p>
		{/if}
		<form method="POST" action="?/addDomain" class="stack" style="--gap: 8px" use:enhance={() => async ({ update }) => update({ reset: false })}>
			<label class="field">
				<span class="label">{domains.length ? 'Add another domain' : 'Your domain'}</span>
				<input
					class="input mono"
					name="host"
					defaultValue={result?.field === 'host' ? (result.host ?? '') : ''}
					placeholder="club.example.com"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
					inputmode="url"
					aria-invalid={result?.field === 'host'}
					aria-describedby="host-help"
				/>
				{#if result?.field === 'host' && result.error}
					<span class="error-text">{result.error}</span>
				{:else}
					<span class="help" id="host-help">A domain you own. We will show the DNS records to add.</span>
				{/if}
			</label>
			<div class="row"><button class="btn" type="submit">Add domain</button></div>
		</form>
	{/if}
</div>

<style>
	.domain {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 16px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}

	h3 {
		font-size: 1.05rem;
		overflow-wrap: anywhere;
	}

	h4 {
		font-size: 1rem;
	}

	.facts {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
	}

	.facts div {
		display: grid;
		grid-template-columns: 7rem minmax(0, 1fr);
		gap: 8px;
	}

	dt {
		font-weight: 600;
	}

	dd {
		margin: 0;
	}

	.handles {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-top: 14px;
		border-top: 1px solid var(--line);
	}

	.remove summary {
		display: flex;
		align-items: center;
		min-height: 44px;
		color: var(--danger);
		font-weight: 600;
		cursor: pointer;
	}
</style>
