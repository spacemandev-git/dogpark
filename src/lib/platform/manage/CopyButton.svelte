<!-- Copies one value. Without script (or clipboard access) the value is still there to select by hand. -->
<script lang="ts">
	let { value, label }: { value: string; label: string } = $props();

	let copied = $state(false);
	let canCopy = $state(false);
	$effect(() => {
		canCopy = typeof navigator !== 'undefined' && Boolean(navigator.clipboard);
	});

	async function copy() {
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			copied = false;
		}
	}
</script>

{#if canCopy}
	<button type="button" class="copy" onclick={copy} aria-label="Copy {label}">
		{copied ? 'Copied' : 'Copy'}
	</button>
	<span class="sr-only" role="status">{copied ? `${label} copied` : ''}</span>
{/if}

<style>
	.copy {
		flex: none;
		min-width: 64px;
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid var(--control);
		border-radius: 999px;
		background: var(--surface);
		color: var(--ink);
		font: 600 0.85rem var(--font);
		cursor: pointer;
	}

	/* The visible box is 36px; the hit area reaches 44px. */
	.copy {
		position: relative;
	}

	.copy::after {
		content: '';
		position: absolute;
		inset: -4px;
	}

	.copy:hover {
		background: var(--surface-alt);
	}
</style>
