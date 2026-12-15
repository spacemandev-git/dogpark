<!--
  Renders rich text from `segmentRichText` as text nodes, mention spans and links. Never uses {@html}:
  the text and facets come from other people's records.
-->
<script lang="ts">
  import { segmentRichText, type Facet } from '@dogpark/shared';
  import { profilePath } from '../paths.ts';
  import type { People } from '../types.ts';

  interface Props {
    text: string;
    facets?: readonly Facet[];
    people?: People;
    /** Clamp to this many lines (feed previews). */
    clamp?: number;
  }

  let { text, facets = [], people, clamp }: Props = $props();
  const segments = $derived(segmentRichText(text, facets));
</script>

<p class={['rich', { clamped: !!clamp }]} style:--clamp={clamp}>
  {#each segments as seg, i (i)}
    {#if seg.link}
      <a href={seg.link.uri} target="_blank" rel="noopener noreferrer">{seg.text}</a>
    {:else if seg.mention}
      <!-- By DID: the handle typed in the text may since have changed; the profile route takes either. -->
      <a class="mention" href={profilePath(seg.mention.did)} title={people?.get(seg.mention.did)?.displayName}>{seg.text}</a>
    {:else}
      {seg.text}
    {/if}
  {/each}
</p>

<style>
  .rich {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .clamped {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: var(--clamp);
    line-clamp: var(--clamp);
    overflow: hidden;
  }
  .mention {
    color: var(--primary-strong);
    font-weight: var(--weight-bold);
    text-decoration: none;
  }
  .mention:hover {
    text-decoration: underline;
  }
  a:not(.mention) {
    word-break: break-all;
  }
</style>
