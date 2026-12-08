<!-- The person's ticket for an event: a QR code of their signed ticket code, to show at the door. -->
<script lang="ts">
  import { qrShape } from '../qr.ts';

  interface Props {
    code: string;
    eventName: string;
    attendeeName: string;
    when: string;
  }

  let { code, eventName, attendeeName, when }: Props = $props();
  const shape = $derived(qrShape(code));
</script>

<figure class="ticket">
  <div class="qr">
    <svg viewBox="0 0 {shape.size} {shape.size}" role="img" aria-label="Ticket QR code for {attendeeName}" shape-rendering="crispEdges">
      <rect width={shape.size} height={shape.size} fill="white" />
      <path d={shape.d} fill="black" />
    </svg>
  </div>
  <figcaption>
    <span class="name">{attendeeName}</span>
    <span class="event">{eventName}</span>
    <span class="when">{when}</span>
    <span class="hint">Show this at the door. Screenshots work too.</span>
  </figcaption>
</figure>

<style>
  .ticket {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-xl);
    border-radius: var(--radius-xl);
    background: var(--primary);
    color: var(--primary-ink);
    text-align: center;
  }
  .qr {
    width: min(240px, 100%);
    padding: var(--space-sm);
    border-radius: var(--radius-md);
    background: white;
  }
  figcaption {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    font-weight: 800;
    font-size: var(--text-lg);
  }
  .event {
    font-weight: var(--weight-bold);
  }
  .when,
  .hint {
    font-size: var(--text-sm);
  }
</style>
