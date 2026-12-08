<!--
  One of someone's posts on their profile: the group it is in, when, the text, and counts. Compact on
  purpose: attachments are only counted, and tapping the card opens the post where they show.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { ProfilePostItem } from '../data/types.ts';
  import { ago, plural } from '../lib/format.ts';
  import RichText from '../ui/RichText.svelte';
  import Icon from '../ui/Icon.svelte';

  let {
    item,
    onopen,
    ongroup,
    onperson,
    onlink,
    ...rest
  }: {
    item: ProfilePostItem;
    onopen: () => void;
    ongroup: () => void;
    onperson?: (did: string) => void;
    onlink?: (url: string) => void;
    [key: string]: unknown;
  } = $props();
  const p = $derived(item.post);
  const counts = $derived(
    [p.commentCount ? plural(p.commentCount, 'comment') : 'No comments yet', p.mediaCount ? plural(p.mediaCount, 'attachment') : ''].filter(Boolean).join(' · '),
  );
</script>

<!-- Holds tappable parts (group name, mentions), so the card itself is not one accessible element. -->
<stackLayout {...rest} class="card" margin="0 16 12 16">
  <gridLayout rows="auto" columns="*, auto">
    <label col={0} text={item.group.name} class="caption brand w-bold" accessibilityRole={AccessibilityRole.Link} accessibilityLabel={`In ${item.group.name}`} ontap={ongroup} />
    <label col={1} text={`${ago(p.createdAt)}${p.editedAt ? ' · edited' : ''}`} class="caption faint" marginLeft={8} />
  </gridLayout>
  {#if p.text}
    <stackLayout ontap={onopen}>
      <RichText text={p.text} facets={p.facets} marginTop={8} maxLines={6} onmention={onperson} {onlink} class="ink" />
    </stackLayout>
  {/if}
  <gridLayout columns="auto, *" marginTop={6} minHeight={40} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`${counts}. Open post`} ontap={onopen}>
    <Icon col={0} name="comment" size={18} class="soft" />
    <label col={1} text={counts} class="caption soft w-semibold" marginLeft={6} verticalAlignment="middle" />
  </gridLayout>
</stackLayout>
