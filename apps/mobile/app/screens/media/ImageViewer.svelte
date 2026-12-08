<!--
  A photo full screen: a post's, comment's or message's image (by its media URL) or a decrypted
  chat photo (a file in the app's cache). Neither platform's image view zooms by itself, so
  pinching scales the image here (up to four times, about the middle of the screen), a drag moves
  a zoomed photo, and a double tap zooms in or back out.
-->
<script lang="ts">
  import { GestureStateTypes, type PanGestureEventData, type PinchGestureEventData, type View } from '@nativescript/core';
  import Screen from '../../ui/Screen.svelte';

  let { src, title, onclose }: { src: string; title: string; onclose: () => void } = $props();
  // The label sits under the image; once the photo is in, a screen reader would still find it.
  let loading = $state(true);

  const MAX_SCALE = 4;
  let scale = $state(1);
  let x = $state(0);
  let y = $state(0);
  let pinchFrom = 1;
  let panFrom = { x: 0, y: 0 };

  /** Keeps a zoomed photo covering the view: it can move by at most what the zoom added on each side. */
  function clampTo(view: View) {
    const size = view.getActualSize();
    const maxX = (size.width * (scale - 1)) / 2;
    const maxY = (size.height * (scale - 1)) / 2;
    x = Math.max(-maxX, Math.min(maxX, x));
    y = Math.max(-maxY, Math.min(maxY, y));
  }

  function pinch(e: PinchGestureEventData) {
    if (e.state === GestureStateTypes.began) pinchFrom = scale;
    scale = Math.max(1, Math.min(MAX_SCALE, pinchFrom * e.scale));
    clampTo(e.view);
  }

  function pan(e: PanGestureEventData) {
    if (scale <= 1) return;
    if (e.state === GestureStateTypes.began) panFrom = { x, y };
    x = panFrom.x + e.deltaX;
    y = panFrom.y + e.deltaY;
    clampTo(e.view);
  }

  function doubleTap() {
    scale = scale > 1 ? 1 : 2.5;
    x = 0;
    y = 0;
  }
</script>

<Screen {title} lead="close" onlead={onclose}>
  <gridLayout class="bg" clipToBounds={true}>
    {#if loading}
      <label text="Loading the photo…" class="soft center" verticalAlignment="middle" />
    {/if}
    <image {src} stretch="aspectFit" loadMode="async" accessibilityLabel={title} onisLoadingChange={(e: { value: boolean }) => (loading = e.value)}
      scaleX={scale} scaleY={scale} translateX={x} translateY={y}
      onpinch={pinch} onpan={pan} ondoubleTap={doubleTap} />
  </gridLayout>
</Screen>
