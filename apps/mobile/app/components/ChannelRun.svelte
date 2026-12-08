<!-- A run of channel messages by one author: one header with name, flairs and time, then each message. -->
<script lang="ts">
  import type { ChannelMessageRow, RoleRow, UserRow } from '@dogpark/stdb';
  import { clockTime } from '../lib/format.ts';
  import { parseFacets, parseMedia } from '../lib/rows.ts';
  import Avatar from '../ui/Avatar.svelte';
  import Flair from '../ui/Flair.svelte';
  import RichText from '../ui/RichText.svelte';
  import MediaGrid from './MediaGrid.svelte';

  let {
    author,
    flairs,
    messages,
    byUri,
    onreply,
    onperson,
    onlink,
    onlongpress,
  }: {
    author: UserRow;
    flairs: RoleRow[];
    messages: ChannelMessageRow[];
    byUri: Map<string, ChannelMessageRow>;
    onreply: (m: ChannelMessageRow) => void;
    onperson?: (did: string) => void;
    onlink?: (url: string) => void;
    onlongpress?: (m: ChannelMessageRow) => void;
  } = $props();
</script>

<gridLayout rows="auto" columns="auto, *" paddingLeft={12} paddingRight={12} marginTop={10}>
  <Avatar col={0} name={author.displayName} id={author.did} src={author.avatarUrl} size={36} verticalAlignment="top" ontap={() => onperson?.(author.did)} />
  <stackLayout col={1} marginLeft={10}>
    <wrapLayout>
      <label text={author.displayName} class="ink w-bold" marginRight={6} ontap={() => onperson?.(author.did)} />
      {#each flairs as f (f.id)}<Flair role={f} marginRight={4} />{/each}
      <label text={clockTime(messages[0]!.createdAt)} class="caption faint" verticalAlignment="middle" />
    </wrapLayout>
    {#each messages as m (m.uri)}
      {@const quoted = m.replyTo ? byUri.get(m.replyTo) : undefined}
      <stackLayout marginTop={2} onlongPress={() => onlongpress?.(m)} ondoubleTap={() => onreply(m)} accessible={true} accessibilityLabel={`${author.displayName}: ${m.hidden ? 'hidden message' : m.text}`} accessibilityHint="Double tap and hold for options">
        {#if quoted}
          <stackLayout class="reply-quote" marginBottom={4} marginTop={4}>
            <label text={quoted.text} class="caption soft" maxLines={2} textWrap={true} />
          </stackLayout>
        {/if}
        {#if m.hidden}
          <label text="Hidden by a moderator." class="caption warning" />
        {:else}
          <RichText text={m.text} facets={parseFacets(m.facets, m.text)} onmention={onperson} {onlink} />
          {@const media = parseMedia(m.media)}
          {#if media.length}<MediaGrid {media} marginTop={6} />{/if}
        {/if}
      </stackLayout>
    {/each}
  </stackLayout>
</gridLayout>
