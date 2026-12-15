<!--
  A deliberate second step for a sensitive action that works without JavaScript: the form sits
  inside a closed <details>, so it takes one click to open and another, on a clearly labelled
  button, to act. Open it from the server (`open`) when the last attempt was refused.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		label: string;
		tone?: 'default' | 'danger';
		open?: boolean;
		children: Snippet;
	}

	let { label, tone = 'default', open = false, children }: Props = $props();
</script>

<details class={['confirm', { danger: tone === 'danger' }]} {open}>
	<summary>{label}</summary>
	<div class="confirm__body">
		{@render children()}
	</div>
</details>

<style>
	.confirm {
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
	}

	summary {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 8px 14px;
		cursor: pointer;
		font-weight: 600;
		color: var(--accent-strong);
	}

	.danger summary {
		color: var(--danger);
	}

	.confirm__body {
		padding: 4px 14px 14px;
	}
</style>
