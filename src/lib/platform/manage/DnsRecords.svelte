<!-- DNS records to add at the domain's registrar, each part with a copy button. Stacked, so long values fit a phone. -->
<script lang="ts">
	import type { DnsRecord } from '@dogpark/communities';
	import CopyButton from './CopyButton.svelte';

	let { records }: { records: readonly DnsRecord[] } = $props();
</script>

<ul class="records">
	{#each records as record, i (i)}
		<li>
			<span class="type">{record.type}</span>
			<div class="part">
				<span class="k">Name</span>
				<code>{record.name}</code>
				<CopyButton value={record.name} label="{record.type} record name" />
			</div>
			<div class="part">
				<span class="k">{record.type === 'TXT' ? 'Value' : 'Points to'}</span>
				<code>{record.value}</code>
				<CopyButton value={record.value} label="{record.type} record value" />
			</div>
		</li>
	{/each}
</ul>

<style>
	.records {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: 12px;
		background: var(--bg);
	}

	.type {
		width: fit-content;
		padding: 1px 8px;
		border-radius: 6px;
		background: var(--sky);
		color: var(--sky-ink);
		font: 700 0.8rem var(--mono);
	}

	.part {
		display: grid;
		grid-template-columns: 5.5rem minmax(0, 1fr) auto;
		gap: 8px;
		align-items: center;
	}

	.k {
		font-size: 0.85rem;
		color: var(--ink-soft);
	}

	code {
		font: 0.9rem var(--mono);
		overflow-wrap: anywhere;
		user-select: all;
	}
</style>
