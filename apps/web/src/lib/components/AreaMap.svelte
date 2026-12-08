<!--
  A map showing a group's posting area as a circle. Read-only, it previews the area; editable, it
  is the picker: click or tap the map, or drag the pin, to move the centre, and the circle follows
  as the radius changes. Leaflet is loaded only when a map is on screen. Tiles come through the
  API's proxy (`map.tileUrl`), so tile servers never learn where anyone looks.
-->
<script lang="ts">
  import type { LatLng } from '@dogpark/shared';
  import type { Circle, Map as LeafletMap, Marker } from 'leaflet';
  import { onMount } from 'svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { locationProblem, useLocation } from '../location.ts';
  import type { MapConfig } from '../types.ts';

  interface Props {
    map: MapConfig;
    /** The area's centre. Editable maps write the picked centre here. */
    center?: LatLng | null;
    radiusMeters: number;
    /** Where to look while there is no centre yet (the admin's last location, say). */
    start?: LatLng | null;
    editable?: boolean;
    /** Names the map for screen readers. */
    label: string;
    height?: string;
  }

  let { map: config, center = $bindable(null), radiusMeters, start = null, editable = false, label, height = '18rem' }: Props = $props();

  const kit = useLocation();
  let container: HTMLDivElement | undefined = $state();
  let leaflet: LeafletMap | null = null;
  let circle: Circle | null = null;
  let marker: Marker | null = null;
  let L: typeof import('leaflet') | null = $state(null);
  let loadFailed = $state(false);
  let locating = $state(false);
  let problem = $state<string | null>(null);
  /** The last centre and radius the view was fitted to, so a click does not re-zoom the map. */
  let fitted = { radius: -1, key: '' };

  /** Far enough out to see most of North America, for an area with no centre and nobody's location. */
  const WORLD_VIEW = { center: { latitude: 39.5, longitude: -98.35 }, zoom: 3 };

  const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  onMount(() => {
    let disposed = false;
    let resize: ResizeObserver | null = null;
    void (async () => {
      try {
        const [mod] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]);
        if (disposed || !container) return;
        const view = center ?? start;
        const m = mod.map(container, { keyboard: true, zoomControl: true, attributionControl: true, worldCopyJump: true });
        m.attributionControl.setPrefix(false);
        mod
          .tileLayer(config.tileUrl, { maxZoom: config.maxZoom, attribution: escapeHtml(config.attribution) })
          .addTo(m);
        if (view) m.setView([view.latitude, view.longitude], center ? 12 : 13);
        else m.setView([WORLD_VIEW.center.latitude, WORLD_VIEW.center.longitude], WORLD_VIEW.zoom);
        if (editable) {
          m.on('click', (e) => {
            const p = e.latlng.wrap();
            center = { latitude: p.lat, longitude: p.lng };
          });
        } else {
          // A preview should not trap the page's scroll on a phone.
          m.scrollWheelZoom.disable();
          m.dragging.disable();
          m.touchZoom.disable();
          m.doubleClickZoom.disable();
        }
        resize = new ResizeObserver(() => m.invalidateSize());
        resize.observe(container);
        leaflet = m;
        L = mod;
      } catch {
        loadFailed = true;
      }
    })();
    return () => {
      disposed = true;
      resize?.disconnect();
      leaflet?.remove();
      leaflet = null;
      circle = null;
      marker = null;
    };
  });

  // Draws the circle and pin wherever the centre and radius are, and fits the view to the area
  // when the radius or the centre changed other than by a click on the map.
  $effect(() => {
    const mod = L;
    const m = leaflet;
    const c = center;
    const r = radiusMeters;
    if (!mod || !m) return;
    if (!c) {
      circle?.remove();
      marker?.remove();
      circle = marker = null;
      return;
    }
    const at: [number, number] = [c.latitude, c.longitude];
    const radius = Number.isFinite(r) && r > 0 ? r : 0;
    if (!circle) {
      circle = mod.circle(at, { radius, className: 'dp-area', interactive: false }).addTo(m);
    } else {
      circle.setLatLng(at);
      circle.setRadius(radius);
    }
    if (!marker) {
      const icon = mod.divIcon({ className: 'dp-pin', html: '<span></span>', iconSize: [28, 28], iconAnchor: [14, 14] });
      marker = mod.marker(at, { icon, draggable: editable, keyboard: editable, title: 'Centre of the area', alt: 'Centre of the area' }).addTo(m);
      marker.on('dragend', () => {
        const p = marker!.getLatLng().wrap();
        center = { latitude: p.lat, longitude: p.lng };
      });
    } else {
      marker.setLatLng(at);
    }
    const key = `${c.latitude},${c.longitude}`;
    if (radius > 0 && (fitted.radius !== radius || (!editable && fitted.key !== key))) {
      m.fitBounds(circle.getBounds(), { padding: [24, 24], maxZoom: 15 });
      fitted = { radius, key };
    } else if (!m.getBounds().contains(at)) {
      m.panTo(at);
    }
  });

  async function useMine() {
    if (!kit) return;
    locating = true;
    problem = null;
    try {
      const result = await kit.here();
      if (typeof result === 'string') problem = locationProblem(result);
      else {
        // The circle moves when the effect runs; forget the last fit so it zooms to the new place.
        fitted = { radius: -1, key: '' };
        center = { latitude: result.latitude, longitude: result.longitude };
      }
    } finally {
      locating = false;
    }
  }

  function centreHere() {
    if (!leaflet) return;
    const p = leaflet.getCenter().wrap();
    center = { latitude: p.lat, longitude: p.lng };
  }
</script>

<div class="area-map">
  <div class="map" style:height bind:this={container} role="region" aria-label={label}>
    {#if loadFailed}
      <p class="failed"><Icon name="alert" size={18} /> The map could not be loaded. Reload the page to try again.</p>
    {/if}
  </div>
  {#if editable}
    <p class="hint small muted">Click or tap the map to put the centre there, or drag the pin. With a keyboard, move the map with the arrow keys and choose “Centre here”.</p>
    <div class="tools">
      {#if kit}
        <Button size="sm" variant="soft" icon="pin" loading={locating} onclick={useMine}>Use my location</Button>
      {/if}
      <Button size="sm" variant="ghost" icon="plus" disabled={!L} onclick={centreHere}>Centre here</Button>
    </div>
    {#if problem}<p class="problem small" role="alert"><Icon name="alert" size={16} /> {problem}</p>{/if}
  {/if}
</div>

<style>
  .area-map {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    min-width: 0;
  }
  .map {
    position: relative;
    width: 100%;
    border-radius: var(--radius-md);
    border: 1px solid var(--line);
    overflow: hidden;
    background: var(--surface-alt);
    /* Leaflet's panes sit above everything nearby without this. */
    isolation: isolate;
    z-index: 0;
  }
  .failed {
    display: flex;
    gap: var(--space-xs);
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: var(--space-lg);
    color: var(--ink-soft);
    text-align: center;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
  .problem {
    display: flex;
    gap: var(--space-xs);
    align-items: flex-start;
    color: var(--danger);
  }
  .map :global(.dp-area) {
    stroke: var(--primary-strong);
    stroke-width: 2px;
    fill: var(--primary);
    fill-opacity: 0.35;
  }
  .map :global(.dp-pin) {
    display: grid;
    place-items: center;
  }
  .map :global(.dp-pin span) {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--primary-strong);
    border: 3px solid var(--surface);
  }
  .map :global(.dp-pin:focus-visible span) {
    outline: 3px solid var(--focus);
    outline-offset: 2px;
  }
  /* Flat controls: Leaflet's own CSS gives them a drop shadow. */
  .map :global(.leaflet-bar) {
    box-shadow: none;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
  }
  .map :global(.leaflet-bar a) {
    background: var(--surface);
    color: var(--ink);
    border-bottom-color: var(--line);
  }
  .map :global(.leaflet-control-attribution) {
    background: var(--surface);
    color: var(--ink-soft);
    font-size: 0.7rem;
  }
  .map :global(.leaflet-control-attribution a) {
    color: var(--ink-soft);
  }
  .map:focus-visible,
  .map :global(.leaflet-container:focus-visible) {
    outline: 3px solid var(--focus);
    outline-offset: 2px;
  }
</style>
