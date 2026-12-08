<!--
  Picks one image (a profile or group picture, or a banner) and lets the person move and zoom it
  inside the frame it will be shown in before it is uploaded, so the picture is cut where they
  chose. The crop is drawn on a canvas here and `file` is the cropped image; the original is kept
  while the picker is open so moving it again starts from the whole picture. An existing picture
  (`currentUrl`) can be repositioned too: it is fetched and cropped the same way.
-->
<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import { centered, clampCrop, MAX_ZOOM, outputSize, panBy, placement, sourceRect, zoomAbout, type Crop, type Size } from '../crop.ts';

  interface Props {
    label: string;
    shape: 'square' | 'wide';
    file?: File | null;
    /** An existing picture to show before a new one is chosen. */
    currentUrl?: string;
  }

  let { label, shape, file = $bindable(null), currentUrl = '' }: Props = $props();
  const uid = $props.id();
  /** Banners are shown at 3:1 everywhere; pictures square (or round, from the same square). */
  const aspect = $derived(shape === 'wide' ? 3 : 1);
  /** Large enough for a sharp banner or avatar, and no larger: the server re-encodes anyway. */
  const maxWidth = $derived(shape === 'wide' ? 1800 : 1024);

  let input: HTMLInputElement | undefined = $state();
  let frame: HTMLDivElement | undefined = $state();
  let frameWidth = $state(0);
  let frameHeight = $state(0);

  /** The whole picture being positioned. Kept after "Done" so moving it again loses nothing. */
  let original = $state<{ url: string; name: string; type: string; size: Size } | null>(null);
  let editing = $state(false);
  let crop = $state<Crop>(centered());
  /** The crop the picture had when editing started, for Cancel. */
  let before: Crop = centered();
  /** Whether the picture being positioned was just chosen, rather than accepted before. */
  let fresh = false;
  let loadingCurrent = $state(false);
  let problem = $state<string | null>(null);

  const preview = $derived(file ? URL.createObjectURL(file) : currentUrl);
  const frameSize = $derived<Size>({ width: frameWidth, height: frameHeight });
  /**
   * The crop as shown: kept covering the frame even when the frame changes size while editing (a
   * rotated phone). Every move starts from this, so the stored crop never drifts out of range.
   */
  const shown = $derived(original && frameWidth > 0 && frameHeight > 0 ? clampCrop(original.size, frameSize, crop) : crop);
  const place = $derived(original && frameWidth > 0 ? placement(original.size, frameSize, shown) : null);

  $effect(() => {
    const url = preview;
    return () => {
      if (file && url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  });

  $effect(() => {
    const url = original?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  });

  /** Decodes a picture to learn its size the way the browser shows it (turned upright). */
  function load(blob: Blob, name: string): Promise<{ url: string; name: string; type: string; size: Size }> {
    const url = URL.createObjectURL(blob);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ url, name, type: blob.type, size: { width: img.naturalWidth, height: img.naturalHeight } });
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('That file could not be opened as a picture.'));
      };
      img.src = url;
    });
  }

  async function chose(picked: File | undefined) {
    if (input) input.value = '';
    if (!picked) return;
    problem = null;
    try {
      original = await load(picked, picked.name);
      before = centered();
      crop = centered();
      fresh = true;
      editing = true;
    } catch (error) {
      problem = error instanceof Error ? error.message : 'That file could not be opened as a picture.';
    }
  }

  async function reposition() {
    problem = null;
    if (original) {
      before = shown;
      fresh = false;
      editing = true;
      return;
    }
    if (!currentUrl) return;
    loadingCurrent = true;
    try {
      const res = await fetch(currentUrl, { credentials: 'include' });
      if (!res.ok) throw new Error();
      original = await load(await res.blob(), label.toLowerCase().replace(/\W+/g, '-'));
      before = centered();
      crop = centered();
      fresh = false;
      editing = true;
    } catch {
      problem = 'The current picture could not be loaded to move it. Choose the image again instead.';
    } finally {
      loadingCurrent = false;
    }
  }

  function cancel() {
    editing = false;
    crop = before;
    // A picture just chosen and never accepted is dropped, so the frame shows what it did before.
    if (fresh) original = null;
    fresh = false;
  }

  async function done() {
    if (!original) return;
    const rect = sourceRect(original.size, frameSize, shown);
    const out = outputSize(rect, aspect, maxWidth);
    const img = new Image();
    img.src = original.url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      problem = 'This browser cannot crop pictures.';
      return;
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height, 0, 0, out.width, out.height);
    // PNG and GIF may be see-through; a JPEG would turn that black.
    const type = original.type === 'image/png' || original.type === 'image/gif' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
    if (!blob) {
      problem = 'The picture could not be cropped. Try another image.';
      return;
    }
    const base = original.name.replace(/\.[^.]*$/, '') || 'picture';
    file = new File([blob], `${base}.${type === 'image/png' ? 'png' : 'jpg'}`, { type });
    fresh = false;
    editing = false;
  }

  function remove() {
    file = null;
    original = null;
    editing = false;
  }

  // Dragging with one pointer moves the picture; two pointers (a pinch) zoom it. Not reactive on
  // purpose: nothing on screen depends on where the fingers are.
  const pointers = new Map<number, { x: number; y: number }>();

  function local(e: PointerEvent): { x: number; y: number } {
    const box = frame!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  function pointerDown(e: PointerEvent) {
    if (!editing) return;
    frame?.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
  }

  function pointerMove(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev || !original) return;
    const next = local(e);
    if (pointers.size === 1) {
      crop = panBy(original.size, frameSize, shown, next.x - prev.x, next.y - prev.y);
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.entries()].map(([id, p]) => (id === e.pointerId ? next : p));
      const [pa, pb] = [...pointers.values()];
      const was = Math.hypot(pa!.x - pb!.x, pa!.y - pb!.y);
      const now = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (was > 0) crop = zoomAbout(original.size, frameSize, shown, shown.zoom * (now / was), (a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
    }
    pointers.set(e.pointerId, next);
  }

  function pointerUp(e: PointerEvent) {
    pointers.delete(e.pointerId);
  }

  function key(e: KeyboardEvent) {
    if (!editing || !original) return;
    const step = e.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = moves[e.key];
    if (move) crop = panBy(original.size, frameSize, shown, move[0], move[1]);
    else if (e.key === '+' || e.key === '=') crop = zoomAbout(original.size, frameSize, shown, shown.zoom * 1.1);
    else if (e.key === '-') crop = zoomAbout(original.size, frameSize, shown, shown.zoom / 1.1);
    else if (e.key === 'Enter') void done();
    else if (e.key === 'Escape') cancel();
    else return;
    e.preventDefault();
  }

  // The wheel zooms. Registered by hand because the page must not scroll under it, which a
  // passive listener cannot stop.
  $effect(() => {
    const el = frame;
    if (!el || !editing) return;
    const wheel = (e: WheelEvent) => {
      if (!original) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      crop = zoomAbout(original.size, frameSize, shown, shown.zoom * Math.exp(-e.deltaY * 0.002), e.clientX - box.left, e.clientY - box.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
</script>

<div class="picker">
  <span class="label" id="{uid}-label">{label}</span>
  {#if editing && original}
    <!-- A focusable drag surface with its own keys; there is no ARIA widget role for "move this". -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      bind:this={frame}
      bind:clientWidth={frameWidth}
      bind:clientHeight={frameHeight}
      class={['frame', shape, 'editing']}
      role="group"
      tabindex="0"
      aria-label="Move the picture: drag it, or use the arrow keys. Plus and minus zoom."
      aria-describedby="{uid}-label"
      onpointerdown={pointerDown}
      onpointermove={pointerMove}
      onpointerup={pointerUp}
      onpointercancel={pointerUp}
      onkeydown={key}
    >
      {#if place}
        <img
          class="moving"
          src={original.url}
          alt=""
          draggable="false"
          style:width="{original.size.width * place.scale}px"
          style:height="{original.size.height * place.scale}px"
          style:transform="translate({place.x}px, {place.y}px)"
        />
      {/if}
      {#if shape === 'square'}<span class="round-hint" aria-hidden="true"></span>{/if}
    </div>
    <label class="zoom">
      <Icon name="search" size={16} />
      <span class="visually-hidden">Zoom</span>
      <input
        type="range"
        min="1"
        max={MAX_ZOOM}
        step="0.01"
        value={shown.zoom}
        oninput={(e) => original && (crop = zoomAbout(original.size, frameSize, shown, Number((e.currentTarget as HTMLInputElement).value)))}
      />
    </label>
    <p class="hint">Drag to move the picture, and zoom to show less of it.</p>
    <div class="row">
      <Button size="sm" variant="primary" icon="check" onclick={done}>Done</Button>
      <Button size="sm" variant="ghost" onclick={cancel}>Cancel</Button>
    </div>
  {:else}
    <div class={['frame', shape]}>
      {#if preview}<img src={preview} alt="{label} preview" />{:else}<Icon name="image" size={28} />{/if}
    </div>
    <div class="row">
      <Button size="sm" icon="upload" onclick={() => input?.click()} aria-describedby="{uid}-label">{preview ? 'Change' : 'Choose image'}</Button>
      {#if original || currentUrl}
        <Button size="sm" variant="ghost" icon="edit" loading={loadingCurrent} onclick={reposition} aria-describedby="{uid}-label">Reposition</Button>
      {/if}
      {#if file}<Button size="sm" variant="ghost" onclick={remove}>Remove</Button>{/if}
    </div>
  {/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  <input bind:this={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" class="visually-hidden" tabindex="-1" aria-labelledby="{uid}-label" onchange={(e) => chose((e.currentTarget as HTMLInputElement).files?.[0])} />
</div>

<style>
  .picker {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    min-width: 0;
  }
  .label {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
  }
  .frame {
    position: relative;
    display: grid;
    place-items: center;
    background: var(--surface-alt);
    color: var(--ink-soft);
    overflow: hidden;
    border: 1px dashed var(--control-line);
  }
  .square {
    width: 112px;
    height: 112px;
    border-radius: 28px;
  }
  .square.editing {
    width: min(240px, 100%);
    height: auto;
    aspect-ratio: 1;
  }
  .wide {
    width: 100%;
    aspect-ratio: 3 / 1;
    border-radius: var(--radius-lg);
  }
  .editing {
    border: 2px solid var(--primary);
    cursor: grab;
    touch-action: none;
    user-select: none;
  }
  .editing:active {
    cursor: grabbing;
  }
  .editing:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 2px;
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .moving {
    position: absolute;
    top: 0;
    left: 0;
    max-width: none;
    object-fit: fill;
    transform-origin: 0 0;
    pointer-events: none;
  }
  /* Profile pictures show round in places; this marks the circle that always stays visible. */
  .round-hint {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px dashed color-mix(in srgb, var(--surface) 80%, transparent);
    pointer-events: none;
  }
  .zoom {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    color: var(--ink-soft);
    max-width: 320px;
  }
  .zoom input {
    flex: 1;
    accent-color: var(--primary);
    min-height: 44px;
  }
  .hint {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .problem {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--danger);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
</style>
