<!-- A role's flair: its emoji and name on its pastel colour, shown next to a member's name. -->
<script lang="ts">
  import type { FlairColor } from '@dogpark/shared';

  interface Props {
    name: string;
    color: FlairColor;
    emoji?: string;
  }

  let { name, color, emoji = '' }: Props = $props();
</script>

<span class="flair" style:background="var(--accent-{color}-fill)" style:color="var(--accent-{color}-ink)">
  {#if emoji}<span class="emoji" aria-hidden="true">{emoji}</span>{/if}
  {name}
</span>

<style>
  .flair {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0 8px;
    border-radius: var(--radius-pill);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    line-height: 1.7;
    white-space: nowrap;
    vertical-align: middle;
  }
  .emoji {
    font-size: 0.95em;
  }
</style>
