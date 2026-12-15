<!-- /admin/audit: the audit log, a page at a time. -->
<script lang="ts">
	import AuditList from '../AuditList.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Audit log · Admin · Dog Park</title>
</svelte:head>

<h1>Audit log</h1>
<AuditList rows={data.rows} />
<nav class="row" aria-label="Pages">
	{#if data.page > 1}<a class="btn ghost" href="?page={data.page - 1}" rel="prev">Newer</a>{/if}
	{#if data.more}<a class="btn ghost" href="?page={data.page + 1}" rel="next">Older</a>{/if}
</nav>
