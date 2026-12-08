<!--
  Placing a picture before it is uploaded: a fixed frame of the picture's shape (square, round for
  a profile picture, 3:1 for a banner) over the photo, which the person drags and pinches until the
  part they want is inside. The zoom buttons do the same as a pinch for those who cannot pinch.
  "Use picture" hands back which part of the photo is in the frame (`lib/crop.ts`); the cutting is
  done natively by whoever opened this.
-->
<script lang="ts">
  import { GestureStateTypes, type EventData, type PanGestureEventData, type PinchGestureEventData, type View } from '@nativescript/core';
  import Screen from '../../ui/Screen.svelte';
  import Button from '../../ui/Button.svelte';
  import { palette } from '../../theme/mode.ts';
  import type { Size } from '../../lib/image-fit.ts';
  import { coverScale, cropRectOf, frameFor, initialView, MAX_ZOOM, panBy, SHAPES, zoomAbout, type CropRect, type CropView, type PictureShape } from '../../lib/crop.ts';

  let {
    src,
    image,
    shape,
    onuse,
    oncancel,
  }: {
    /** An upright copy of the picture, small enough to show. */
    src: string;
    /** Its size in pixels. */
    image: Size;
    shape: PictureShape;
    onuse: (rect: CropRect) => void;
    oncancel: () => void;
  } = $props();

  const MARGIN = 24;
  const ZOOM_STEP = 1.25;

  let area = $state<Size>({ width: 0, height: 0 });
  let view = $state<CropView | null>(null);

  const frame = $derived(view?.frame ?? { width: 0, height: 0 });
  // Size on screen at zoom 1; the zoom itself is a scale transform about the picture's centre.
  const shown = $derived.by(() => {
    if (!view) return { width: 0, height: 0 };
    const s = coverScale(view.image, view.frame);
    return { width: view.image.width * s, height: view.image.height * s };
  });
  const sideW = $derived(Math.max(0, (area.width - frame.width) / 2));
  const sideH = $derived(Math.max(0, (area.height - frame.height) / 2));
  const title = $derived(shape === 'banner' ? 'Place the banner' : 'Place the picture');
  const zoomPercent = $derived(Math.round((view?.zoom ?? 1) * 100));

  function measured(e: EventData) {
    const size = (e.object as View).getActualSize();
    if (size.width <= 0 || size.height <= 0) return;
    if (size.width === area.width && size.height === area.height) return;
    area = { width: size.width, height: size.height };
    // A new size (rotation) starts over: the old offsets were for another frame.
    view = initialView(image, frameFor(area, SHAPES[shape].aspect, MARGIN));
  }

  // Both gestures report totals since they began; each step applies only what changed since the
  // last, so a pinch and a drag at once add up instead of overwriting each other.
  let lastScale = 1;
  let lastPan = { x: 0, y: 0 };

  function pinch(e: PinchGestureEventData) {
    if (!view) return;
    if (e.state === GestureStateTypes.began) lastScale = 1;
    const factor = e.scale / lastScale;
    lastScale = e.scale;
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    view = zoomAbout(view, factor, e.getFocusX() - area.width / 2, e.getFocusY() - area.height / 2);
  }

  function pan(e: PanGestureEventData) {
    if (!view) return;
    if (e.state === GestureStateTypes.began) lastPan = { x: 0, y: 0 };
    const dx = e.deltaX - lastPan.x;
    const dy = e.deltaY - lastPan.y;
    lastPan = { x: e.deltaX, y: e.deltaY };
    view = panBy(view, dx, dy);
  }

  function zoomBy(factor: number) {
    if (view) view = zoomAbout(view, factor);
  }

  function use() {
    if (view) onuse(cropRectOf(view));
  }
</script>

<Screen {title} lead="close" onlead={oncancel}>
  <gridLayout rows="*, auto">
    <!-- The gestures are on the whole area, so a drag that starts outside the frame still moves the picture. -->
    <gridLayout row={0} class="bg" clipToBounds={true} onlayoutChanged={measured} onpan={pan} onpinch={pinch}
      accessibilityLabel={`Picture to place. Zoom ${zoomPercent} percent. Drag to move it, pinch or use the zoom buttons to zoom.`}>
      {#if view}
        <absoluteLayout isUserInteractionEnabled={false}>
          <image {src} stretch="fill" loadMode="async" accessibilityHidden={true}
            width={shown.width} height={shown.height}
            left={(area.width - shown.width) / 2} top={(area.height - shown.height) / 2}
            scaleX={view.zoom} scaleY={view.zoom} translateX={view.x} translateY={view.y} />
        </absoluteLayout>
        <!-- Everything outside the frame is dimmed; the frame itself is outlined, round for a profile picture. -->
        <gridLayout rows={`${sideH}, ${frame.height}, ${sideH}`} columns={`${sideW}, ${frame.width}, ${sideW}`}
          isUserInteractionEnabled={false} accessibilityHidden={true}>
          <stackLayout row={0} col={0} colSpan={3} backgroundColor={$palette.overlay}></stackLayout>
          <stackLayout row={2} col={0} colSpan={3} backgroundColor={$palette.overlay}></stackLayout>
          <stackLayout row={1} col={0} backgroundColor={$palette.overlay}></stackLayout>
          <stackLayout row={1} col={2} backgroundColor={$palette.overlay}></stackLayout>
          <stackLayout row={1} col={1} borderWidth={2} borderColor={$palette.primary}></stackLayout>
          {#if shape === 'round'}
            <stackLayout row={1} col={1} borderWidth={2} borderColor={$palette.primary} borderRadius={frame.width / 2}></stackLayout>
          {/if}
        </gridLayout>
      {/if}
    </gridLayout>

    <stackLayout row={1} class="p-lg">
      <label text="Drag to move the picture, pinch to zoom." class="soft" textWrap={true} marginBottom={12} />
      <gridLayout columns="*, 12, *" marginBottom={12}>
        <Button col={0} text="Zoom out" variant="soft" size="sm" disabled={!view || view.zoom <= 1} ontap={() => zoomBy(1 / ZOOM_STEP)} />
        <Button col={2} text="Zoom in" variant="soft" size="sm" disabled={!view || view.zoom >= MAX_ZOOM} ontap={() => zoomBy(ZOOM_STEP)} />
      </gridLayout>
      <gridLayout columns="*, 12, *">
        <Button col={0} text="Cancel" variant="quiet" ontap={oncancel} />
        <Button col={2} text="Use picture" disabled={!view} ontap={use} />
      </gridLayout>
    </stackLayout>
  </gridLayout>
</Screen>
