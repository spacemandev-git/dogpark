<!--
  The answer to one form, shown beside that form. Every action returns
  `{ action, ok, message }`; this shows it only when `action` is the one this spot is for.
-->
<script lang="ts">
	interface Outcome {
		action: string;
		ok: boolean;
		message: string;
	}

	interface Props {
		form: Outcome | null | undefined;
		action: string | string[];
	}

	let { form, action }: Props = $props();

	const show = $derived(
		form && (Array.isArray(action) ? action.includes(form.action) : form.action === action) ? form : null
	);
</script>

{#if show}
	<p class="alert {show.ok ? 'ok' : 'danger'}" role={show.ok ? 'status' : 'alert'}>
		{show.message}
	</p>
{/if}
