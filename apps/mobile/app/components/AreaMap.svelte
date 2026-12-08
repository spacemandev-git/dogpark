<!--
  A map built from native image tiles (OpenStreetMap, through the API's tile proxy), with a group's
  area drawn as a circle. No WebView and no map SDK: `lib/map.ts` works out which 256-point tiles
  cover the view, and only those (plus one on each side) exist as image views, keyed so a tile
  that stays on screen keeps its view while the map moves.

  `picker`: the map can be dragged and zoomed (pinch or the buttons), the centre of the map is the
  centre of the area, and "Use my location" moves there. Otherwise it is a still preview fitted to
  the area.
-->
<script lang="ts">
  import { GestureStateTypes, type EventData, type PanGestureEventData, type PinchGestureEventData, type TouchGestureEventData, type View } from '@nativescript/core';
  import type { LatLng } from '@dogpark/shared';
  import type { MapConfig } from '../data/types.ts';
  import { untrack } from 'svelte';
  import IconButton from '../ui/IconButton.svelte';
  import { MIN_ZOOM, panBy, radiusInPoints, TILE_SIZE, tileUrl, visibleTiles, zoomToFit } from '../lib/map.ts';

  let {
    map,
    center = $bindable(),
    radiusMeters = null,
    picker = false,
    height = 240,
    label,
    initialZoom,
    onlocate,
    ...rest
  }: {
    map: MapConfig | null;
    /** The centre of the map, which is the centre of the area. */
    center: LatLng;
    radiusMeters?: number | null;
    picker?: boolean;
    height?: number;
    /** What a screen reader hears for the map itself. */
    label: string;
    /** Picker only: where to start instead of fitting the area (zoomed out, when there is nowhere better to start). */
    initialZoom?: number;
    /** "Use my location": resolves with where the phone is, or null (the caller explains why). */
    onlocate?: () => Promise<LatLng | null>;
    [key: string]: unknown;
  } = $props();

  let width = $state(0);
  let viewHeight = $state(0);
  /** Null until the view has a size, which the first zoom is fitted to. */
  let zoom = $state<number | null>(null);
  /** Pinch feedback between whole zoom levels; reset when the fingers lift. */
  let pinchScale = $state(1);
  let locating = $state(false);
  let panFrom: LatLng | null = null;
  let pinching = false;

  const maxZoom = $derived(map?.maxZoom ?? 18);
  const tiles = $derived(map && zoom !== null && width > 0 ? visibleTiles(center, zoom, width, viewHeight, 1) : []);
  const circle = $derived.by(() => {
    if (!radiusMeters || zoom === null || width === 0) return null;
    const r = radiusInPoints(radiusMeters, center.latitude, zoom);
    // Bigger than the view in every direction: everything shown is inside, so tint it all rather
    // than lay out a circle thousands of points wide.
    if (r > Math.hypot(width, viewHeight) / 2 + 4) return { cover: true, r };
    return { cover: false, r: Math.max(r, 3) };
  });

  function fitZoom(): number {
    if (!radiusMeters) return Math.min(maxZoom, 13);
    return zoomToFit(radiusMeters, center.latitude, Math.min(width, viewHeight), Math.min(maxZoom, 17));
  }

  function measured(e: EventData) {
    const size = (e.object as View).getActualSize();
    width = size.width;
    viewHeight = size.height;
  }

  /** The radius the picker last fitted to; `undefined` before the first fit. */
  let fittedRadius: number | null | undefined;

  // A preview follows its area (radius and centre). The picker fits once, and again when the radius
  // changes, but never because the centre moved: that is the person dragging.
  $effect(() => {
    const r = radiusMeters;
    if (width === 0) return;
    if (!picker) {
      void center;
      zoom = fitZoom();
      return;
    }
    if (fittedRadius === undefined && initialZoom !== undefined) {
      fittedRadius = r;
      zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, initialZoom));
      return;
    }
    if (fittedRadius === r) return;
    fittedRadius = r;
    zoom = untrack(fitZoom);
  });

  function setZoom(next: number) {
    zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, Math.round(next)));
  }

  function pan(e: PanGestureEventData) {
    if (!picker || zoom === null || pinching) return;
    if (e.state === GestureStateTypes.began || !panFrom) panFrom = center;
    center = panBy(panFrom, zoom, e.deltaX, e.deltaY);
    if (e.state === GestureStateTypes.ended || e.state === GestureStateTypes.cancelled) panFrom = null;
  }

  function pinch(e: PinchGestureEventData) {
    if (!picker || zoom === null) return;
    if (e.state === GestureStateTypes.began) pinching = true;
    pinchScale = Math.max(0.25, Math.min(4, e.scale));
    if (e.state === GestureStateTypes.ended || e.state === GestureStateTypes.cancelled) {
      setZoom(zoom + Math.round(Math.log2(pinchScale)));
      pinchScale = 1;
      pinching = false;
      panFrom = null;
    }
  }

  /**
   * Android: a scroll view around the picker would take a vertical drag for itself. Holding the
   * parents off while a finger is on the map keeps the drag on the map.
   */
  function touch(e: TouchGestureEventData) {
    if (!picker || !__ANDROID__) return;
    const native = e.view.android as android.view.View | undefined;
    const parent = native?.getParent();
    if (!parent) return;
    if (e.action === 'down') parent.requestDisallowInterceptTouchEvent(true);
    else if (e.action === 'up' || e.action === 'cancel') parent.requestDisallowInterceptTouchEvent(false);
  }

  async function locate() {
    if (!onlocate) return;
    locating = true;
    try {
      const point = await onlocate();
      if (point) {
        center = point;
        if (zoom !== null && zoom < 11) setZoom(fitZoom());
      }
    } finally {
      locating = false;
    }
  }
</script>

<gridLayout {...rest} class="map" height={height} clipToBounds={true} onlayoutChanged={measured}>
  <absoluteLayout
    scaleX={pinchScale}
    scaleY={pinchScale}
    accessible={true}
    accessibilityLabel={label}
    accessibilityHint={picker ? 'Drag to move the area. Pinch or use the buttons to zoom.' : ''}
    onpan={pan}
    onpinch={pinch}
    ontouch={touch}
  >
    {#each tiles as t (t.key)}
      <image src={tileUrl(map!.tileUrl, t)} left={t.left} top={t.top} width={TILE_SIZE} height={TILE_SIZE} loadMode="async" stretch="fill" accessibilityHidden={true} />
    {/each}
    {#if circle?.cover}
      <stackLayout class="map-area" left={0} top={0} width={width} height={viewHeight} borderWidth={0} isUserInteractionEnabled={false} />
    {:else if circle}
      <stackLayout
        class="map-area"
        left={width / 2 - circle.r}
        top={viewHeight / 2 - circle.r}
        width={circle.r * 2}
        height={circle.r * 2}
        borderRadius={circle.r}
        isUserInteractionEnabled={false}
      />
    {/if}
    {#if width > 0}
      <stackLayout class="map-mark" left={width / 2 - 5} top={viewHeight / 2 - 5} width={10} height={10} borderRadius={5} isUserInteractionEnabled={false} />
    {/if}
  </absoluteLayout>

  {#if !map}
    <label text="The map is not available right now." class="soft center" textWrap={true} verticalAlignment="middle" padding={16} />
  {:else}
    <label text={map.attribution} class="map-attrib" horizontalAlignment="right" verticalAlignment="bottom" margin={6} textWrap={true} maxWidth={width > 0 ? width - 12 : 240} />
  {/if}

  {#if picker && map}
    <stackLayout horizontalAlignment="right" verticalAlignment="top" margin={6}>
      <IconButton name="add" label="Zoom in" class="map-btn" disabled={zoom === null || zoom >= maxZoom} ontap={() => zoom !== null && setZoom(zoom + 1)} />
      <IconButton name="remove" label="Zoom out" class="map-btn" marginTop={6} disabled={zoom === null || zoom <= MIN_ZOOM} ontap={() => zoom !== null && setZoom(zoom - 1)} />
      {#if onlocate}
        <IconButton name="myLocation" label="Use my location" class="map-btn" marginTop={6} disabled={locating} ontap={locate} />
      {/if}
    </stackLayout>
  {/if}
</gridLayout>
