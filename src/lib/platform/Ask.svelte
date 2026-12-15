<!-- The end of a sentence that tells someone whom to ask: "To start more, <Ask />." -->
<script lang="ts">
	import { page } from '$app/state';

	const support = $derived(page.data.operator?.support);
</script>

{#if support}write to <a href="mailto:{support}">{support}</a>{:else}ask whoever runs this server{/if}
