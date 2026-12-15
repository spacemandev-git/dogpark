<!--
  Someone's picture, or their initials when they have none: a circle `size` pixels across. Pass
  `alt=""` when the name is printed right beside it.
-->
<script lang="ts">
	import { avatarUrl, initials, type AvatarOwner } from '#lib/avatar.ts';

	interface Props {
		owner: AvatarOwner & { name: string | null };
		size?: number;
		alt?: string;
	}

	let { owner, size = 44, alt }: Props = $props();

	const src = $derived(avatarUrl(owner));
	const label = $derived(alt ?? `${owner.name || 'Their'} picture`);
	// Remembers which URL failed, so a new picture gets a fresh chance to load.
	let failedSrc = $state<string | null>(null);
</script>

<span class="avatar" style:--size="{size}px">
	{#if src && src !== failedSrc}
		<img {src} alt={label} width={size} height={size} loading="lazy" decoding="async" onerror={() => (failedSrc = src)} />
	{:else}
		<span aria-hidden={alt === '' ? 'true' : undefined} role={alt === '' ? undefined : 'img'} aria-label={alt === '' ? undefined : label}>
			{initials(owner.name)}
		</span>
	{/if}
</span>

<style>
	.avatar {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: var(--size);
		height: var(--size);
		border-radius: 50%;
		overflow: hidden;
		background: var(--accent, #cfe8d8);
		color: var(--ink, #23211c);
		font-weight: 700;
		font-size: calc(var(--size) * 0.38);
	}

	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
</style>
