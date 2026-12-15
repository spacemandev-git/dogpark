<!--
  A ticket's QR code, drawn for the front page's pictures. It encodes nothing: the three corner
  squares are real QR finder patterns, the rest is a fixed pattern from `seed`.
-->
<script lang="ts">
	let { size = 84, seed = 7 }: { size?: number; seed?: number } = $props();

	const N = 21;

	function finder(x: number, y: number): boolean | null {
		for (const [ox, oy] of [
			[0, 0],
			[N - 7, 0],
			[0, N - 7]
		] as const) {
			const dx = x - ox;
			const dy = y - oy;
			if (dx >= -1 && dx <= 7 && dy >= -1 && dy <= 7) {
				if (dx < 0 || dy < 0 || dx > 6 || dy > 6) return false;
				const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
				return ring !== 2;
			}
		}
		return null;
	}

	const cells = $derived.by(() => {
		const out: [number, number][] = [];
		let s = Math.imul(seed, 2654435761) >>> 0;
		for (let y = 0; y < N; y++) {
			for (let x = 0; x < N; x++) {
				const f = finder(x, y);
				s = (Math.imul(s, 1103515245) + 12345) >>> 0;
				if (f === true || (f === null && (s >>> 16) % 5 < 2)) out.push([x, y]);
			}
		}
		return out;
	});
</script>

<svg width={size} height={size} viewBox="-1 -1 {N + 2} {N + 2}" aria-hidden="true" shape-rendering="crispEdges">
	<rect x="-1" y="-1" width={N + 2} height={N + 2} fill="#ffffff" />
	{#each cells as [x, y] (`${x}-${y}`)}
		<rect {x} {y} width="1" height="1" fill="#2b2733" />
	{/each}
</svg>
