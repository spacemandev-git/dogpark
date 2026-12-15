<!--
  The box someone checks to agree to the terms, on /signup and /terms/accept. The links open beside
  the form, so reading them does not lose what was typed.
-->
<script lang="ts">
	let {
		checked = $bindable(false),
		name,
		error,
		onchange
	}: { checked?: boolean; name?: string; error?: string | undefined; onchange?: () => void } = $props();
</script>

<div class="field">
	<label class="check">
		<input type="checkbox" {name} bind:checked {onchange} required aria-invalid={!!error} aria-describedby={error ? 'terms-error' : undefined} />
		<span>
			I am 13 or older, I agree to the <a href="/terms" target="_blank">terms of service</a>, and I have read the
			<a href="/privacy" target="_blank">privacy notice</a>.
		</span>
	</label>
	{#if error}<span class="error-text" id="terms-error">{error}</span>{/if}
</div>
