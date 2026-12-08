<!--
  Rich text from `segmentRichText`: plain runs, tappable mentions and tappable links, as native
  spans. Never HTML. Links open in the system browser through `onlink`.
-->
<script lang="ts">
  import { segmentRichText, type Facet } from '@dogpark/shared';
  let {
    text,
    facets = [],
    onmention,
    onlink,
    class: cls = 'ink',
    ...rest
  }: { text: string; facets?: Facet[]; onmention?: (did: string) => void; onlink?: (uri: string) => void; class?: string; [key: string]: unknown } = $props();
  const segments = $derived(segmentRichText(text, facets));
  const links = $derived(segments.filter((s) => s.link || s.mention));
</script>

<label {...rest} class={cls} textWrap={true} accessible={true} accessibilityLabel={text} accessibilityHint={links.length ? 'Contains links. Use the actions menu to open them.' : ''}>
  <formattedString>
    {#each segments as seg, i (i)}
      {#if seg.mention}
        <span text={seg.text} class="link" fontWeight="600" onlinkTap={() => onmention?.(seg.mention!.did)} />
      {:else if seg.link}
        <span text={seg.text} class="link" textDecoration="underline" onlinkTap={() => onlink?.(seg.link!.uri)} />
      {:else}
        <span text={seg.text} />
      {/if}
    {/each}
  </formattedString>
</label>
