<!-- A post in a feed: author, group, text, its poll, attachments, link preview and the comment count. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { MediaRef } from '@dogpark/shared';
  import type { PostItem } from '../data/types.ts';
  import { ago, plural } from '../lib/format.ts';
  import PersonLine from './PersonLine.svelte';
  import MediaGrid from './MediaGrid.svelte';
  import EmbedCard from './EmbedCard.svelte';
  import PollBlock from './PollBlock.svelte';
  import RichText from '../ui/RichText.svelte';
  import Icon from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';

  let {
    item,
    showGroup = true,
    full = false,
    onopen,
    ongroup,
    onperson,
    onlink,
    onmedia,
    onmenu,
    onvote,
    ...rest
  }: {
    item: PostItem;
    showGroup?: boolean;
    full?: boolean;
    onopen?: () => void;
    ongroup?: () => void;
    onperson?: (did: string) => void;
    onlink?: (url: string) => void;
    onmedia?: (m: MediaRef) => void;
    onmenu?: () => void;
    /** Votes in the post's poll, or with null takes the vote back. */
    onvote?: (option: number | null) => Promise<void>;
    [key: string]: unknown;
  } = $props();
  const p = $derived(item.post);
</script>

<!-- The comment row is a 44-high touch target, so the card needs little padding below it. -->
<stackLayout {...rest} class="card" marginLeft={full ? 0 : 16} marginRight={full ? 0 : 16} marginBottom={12} paddingBottom={full ? 16 : 4} borderWidth={full ? 0 : 1} borderRadius={full ? 0 : 20}>
  {#if showGroup}
    <label text={item.group.name} class="caption brand w-bold" marginBottom={8} accessibilityRole={AccessibilityRole.Link} accessibilityLabel={`In ${item.group.name}`} ontap={() => ongroup?.()} />
  {/if}
  <gridLayout rows="auto" columns="*, auto">
    <PersonLine col={0} user={item.author} flairs={item.flairs} meta={`${ago(p.createdAt)}${p.editedAt ? ' · edited' : ''}`} {onperson} />
    {#if onmenu}<IconButton col={1} name="moreHoriz" label="Post options" ontap={onmenu} verticalAlignment="top" />{/if}
  </gridLayout>
  {#if p.hidden}
    <gridLayout rows="auto" columns="auto, *" class="alert alert-warn" marginTop={10}>
      <Icon col={0} name="hidden" size={18} />
      <label col={1} text="Hidden by a moderator. Only its author and moderators can see it." textWrap={true} marginLeft={8} />
    </gridLayout>
  {/if}
  <stackLayout ontap={() => onopen?.()} accessible={false}>
    {#if p.text}
      <RichText text={p.text} facets={item.facets} marginTop={10} maxLines={full ? 0 : 8} onmention={onperson} {onlink} class="ink t-md" />
    {/if}
  </stackLayout>
  {#if item.poll}<PollBlock poll={item.poll} {onvote} marginTop={10} />{/if}
  {#if item.media.length}<MediaGrid media={item.media} marginTop={10} onopen={onmedia} />{/if}
  {#if item.embed}<EmbedCard embed={item.embed} marginTop={10} onopen={onlink} />{/if}
  {#if !full}
    <gridLayout columns="auto, *" marginTop={8} minHeight={44} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`${plural(p.commentCount, 'comment')}. Open post`} ontap={() => onopen?.()}>
      <Icon col={0} name="comment" size={20} class="soft" />
      <label col={1} text={p.commentCount ? plural(p.commentCount, 'comment') : 'Comment'} class="caption soft w-semibold" marginLeft={6} verticalAlignment="middle" />
    </gridLayout>
  {/if}
</stackLayout>
