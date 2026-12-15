<!-- Audit rows as a list that reads at any width: when, who did it, to whom, and what. -->
<script lang="ts">
	import { fmtDateTime } from '#lib/components/admin/format.ts';
	import { describeAudit } from '#lib/components/admin/describe.ts';
	import type { AuditRow } from '#lib/server/admin/queries.ts';

	let { rows }: { rows: AuditRow[] } = $props();
</script>

{#if rows.length === 0}
	<p class="muted">Nothing yet.</p>
{:else}
	<ul class="stack" style="--gap: 8px; padding: 0; margin: 0; list-style: none">
		{#each rows as row (row.id)}
			<li class="panel stack" style="--gap: 4px">
				<span>{describeAudit(row.action, row.detail)}</span>
				<span class="muted small">
					{fmtDateTime(row.createdAt)} ·
					{row.actorId ? `by ${row.actorName || 'an admin'}` : 'by the system'}
					{#if row.targetAccountId}
						· <a href="/admin/accounts/{row.targetAccountId}">{row.targetName || row.targetHandle || 'an account'}</a>
					{/if}
				</span>
			</li>
		{/each}
	</ul>
{/if}
