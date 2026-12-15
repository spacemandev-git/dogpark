<!--
  "Pick your address": a slug field between `https://` and `.dogpark.space` that opens /start with
  it filled in. A plain GET form, so it works before any script.
-->
<script lang="ts">
	let { host, id = 'address' }: { host: string; id?: string } = $props();
</script>

<form class="address-form" method="GET" action="/start">
	<label class="sr-only" for={id}>Your community's address</label>
	<div class="box">
		<span class="pre" aria-hidden="true">https://</span>
		<input
			{id}
			name="slug"
			placeholder="yourclub"
			autocomplete="off"
			autocapitalize="none"
			spellcheck="false"
			maxlength="30"
			aria-describedby="{id}-suffix"
		/>
		<span class="post" id="{id}-suffix">.{host}</span>
	</div>
	<button class="btn" type="submit">Start</button>
</form>

<style>
	.address-form {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		width: 100%;
		max-width: 34rem;
	}

	.box {
		display: flex;
		align-items: center;
		flex: 1 1 16rem;
		min-width: 0;
		min-height: 52px;
		padding: 0 14px;
		border: 1.5px solid var(--control);
		border-radius: 14px;
		background: var(--surface);
		font-family: var(--mono);
		font-size: 16px;
	}

	.box:focus-within {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}

	.pre,
	.post {
		flex: none;
		color: var(--ink-soft);
	}

	.pre {
		display: none;
	}

	input {
		flex: 0 1 auto;
		field-sizing: content;
		min-width: 5ch;
		min-height: 48px;
		padding: 0 2px;
		border: 0;
		background: none;
		color: var(--accent-strong);
		font: 700 16px var(--mono);
	}

	input:focus {
		outline: none;
	}

	.btn {
		min-height: 52px;
		flex: 0 0 auto;
	}

	@media (min-width: 480px) {
		.pre {
			display: inline;
		}
	}
</style>
