<!-- A community's icon, or its initials on its colour when it has none. Decorative: the name is always beside it. -->
<script lang="ts">
	import { initials, inkOn } from './brand.ts';

	let {
		slug,
		name,
		accent,
		iconVersion,
		size = 48
	}: { slug: string; name: string; accent: string; iconVersion: number; size?: number } = $props();
</script>

{#if iconVersion > 0}
	<img class="mark" src="/communities/{slug}/icon?v={iconVersion}" width={size} height={size} alt="" style:--size="{size}px" />
{:else}
	<span class="mark" aria-hidden="true" style:--size="{size}px" style:background={accent} style:color={inkOn(accent)}>{initials(name)}</span>
{/if}

<style>
	.mark {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: var(--size);
		height: var(--size);
		border-radius: calc(var(--size) * 0.28);
		font: 700 calc(var(--size) * 0.36) / 1 var(--display);
		object-fit: cover;
	}
</style>
