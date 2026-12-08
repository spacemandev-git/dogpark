<!--
  A comment and its replies, nested with a thread line. Deep threads stop indenting at a readable
  depth; replies below that keep the same indent.
-->
<script lang="ts">
  import Self from './CommentThread.svelte';
  import type { CommentItem } from '../data/types.ts';
  import { ago } from '../lib/format.ts';
  import PersonLine from './PersonLine.svelte';
  import RichText from '../ui/RichText.svelte';
  import MediaGrid from './MediaGrid.svelte';

  let {
    node,
    depth = 0,
    onreply,
    onperson,
    onlink,
    onmenu,
  }: {
    node: CommentItem;
    depth?: number;
    onreply: (c: CommentItem) => void;
    onperson?: (did: string) => void;
    onlink?: (url: string) => void;
    onmenu?: (c: CommentItem) => void;
  } = $props();
  const indent = $derived(depth === 0 ? 0 : 20);
</script>

<gridLayout rows="auto" columns="auto, *" marginLeft={indent} marginTop={12}>
  {#if depth > 0}<stackLayout col={0} width={2} class="thread-line" marginRight={10} />{/if}
  <stackLayout col={1}>
    <PersonLine user={node.author} flairs={node.flairs} meta={ago(node.comment.createdAt)} size={32} {onperson} />
    {#if node.comment.hidden}
      <label text="Hidden by a moderator." class="caption warning" marginLeft={42} marginTop={4} />
    {/if}
    <RichText text={node.comment.text} facets={node.facets} marginLeft={42} marginTop={4} onmention={onperson} {onlink} />
    {#if node.media.length}<MediaGrid media={node.media} marginLeft={42} marginTop={6} />{/if}
    <stackLayout orientation="horizontal" marginLeft={34}>
      <button class="btn btn-sm btn-ghost" text="Reply" accessibilityLabel={`Reply to ${node.author.displayName}`} ontap={() => onreply(node)} />
      {#if onmenu}<button class="btn btn-sm btn-ghost" text="More" accessibilityLabel="Comment options" ontap={() => onmenu(node)} />{/if}
    </stackLayout>
    {#each node.children as child (child.comment.uri)}
      <Self node={child} depth={Math.min(depth + 1, 4)} {onreply} {onperson} {onlink} {onmenu} />
    {/each}
  </stackLayout>
</gridLayout>
