<!--
  A post with its comment thread. Replies nest (the indent stops growing past a few levels); the
  composer at the bottom replies to the post or to the comment picked with "Reply". Moderators get
  hide in the menu; everyone else gets report.
-->
<script lang="ts">
  import { LIMITS, REPORT_REASONS, type MediaRef, type ReportReason, type UserSummary } from '@dogpark/shared';
  import { Dialogs } from '@nativescript/core';
  import type { CommentItem, ContentDraft, PickedFile, PostData, Source, UploadProgress } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Sheet from '../../ui/Sheet.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import PostCard from '../../components/PostCard.svelte';
  import CommentThread from '../../components/CommentThread.svelte';
  import MessageComposer from '../../components/MessageComposer.svelte';
  import PostingNotice from '../../components/PostingNotice.svelte';
  import type { ShareLocationResult } from '@dogpark/client-core';
  import { plural } from '../../lib/format.ts';
  import { toast, toastError } from '../../ui/toast.ts';
  import type { MenuItem } from '../../ui/types.ts';

  let {
    source,
    onretry,
    ongroup,
    onperson,
    onlink,
    onmedia,
    onvote,
    searchUsers,
    upload,
    oncomment,
    onhide,
    onreport,
    onsharelocation,
    onopensettings,
  }: {
    source: Source<PostData>;
    onretry: () => void;
    ongroup: (did: string) => void;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    onmedia: (m: MediaRef) => void;
    onvote: (uri: string, option: number | null) => Promise<void>;
    searchUsers: (q: string) => Promise<UserSummary[]>;
    upload: (file: PickedFile, onProgress: (p: UploadProgress) => void) => Promise<MediaRef>;
    oncomment: (parentUri: string | null, draft: ContentDraft) => Promise<void>;
    onhide: (uri: string, hidden: boolean) => Promise<void>;
    onreport: (uri: string, reason: ReportReason) => Promise<void>;
    onsharelocation: () => Promise<ShareLocationResult>;
    onopensettings: () => void;
  } = $props();

  let replyTo = $state<CommentItem | null>(null);
  let menu = $state<{ uri: string; hidden: boolean; mine: boolean } | null>(null);

  const REASONS: Record<ReportReason, string> = {
    spam: 'Spam',
    violation: 'Breaks the group rules',
    misleading: 'Misleading',
    nsfw: 'Not safe for work',
    rude: 'Rude or harassing',
    other: 'Something else',
  };

  async function report(uri: string) {
    const labels = REPORT_REASONS.map((r) => REASONS[r]);
    const choice = await Dialogs.action({ title: 'Why are you reporting this?', cancelButtonText: 'Cancel', actions: labels });
    const reason = REPORT_REASONS.find((r) => REASONS[r] === choice);
    if (!reason) return;
    try {
      await onreport(uri, reason);
      toast('Thanks. The group’s moderators will take a look.');
    } catch (e) {
      toastError(e);
    }
  }

  const count = (list: CommentItem[]): number => list.reduce((n, c) => n + 1 + count(c.children), 0);

  function menuItems(d: PostData): MenuItem[] {
    if (!menu) return [];
    const m = menu;
    const items: MenuItem[] = [];
    if (d.viewer.canModerate) items.push({ icon: 'hidden', label: m.hidden ? 'Unhide for members' : 'Hide from members', danger: !m.hidden, ontap: () => onhide(m.uri, !m.hidden).then(() => toast(m.hidden ? 'Visible again' : 'Hidden')).catch(toastError) });
    if (!m.mine) items.push({ icon: 'flag', label: 'Report', ontap: () => void report(m.uri) });
    return items;
  }
</script>

<Screen title="Post" subtitle={$source.status === 'ready' ? $source.value.item.group.name : ''}>
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: PostData)}
      <gridLayout rows="*, auto">
        <scrollView row={0}>
          <stackLayout paddingBottom={16}>
            <PostCard item={d.item} full={true} ongroup={() => ongroup(d.item.group.did)} {onperson} {onlink} {onmedia}
              onvote={(option: number | null) => onvote(d.item.post.uri, option)}
              onmenu={() => (menu = { uri: d.item.post.uri, hidden: d.item.post.hidden, mine: d.item.author.did === d.viewer.did })} />
            <label text={plural(count(d.comments), 'comment')} class="overline soft" margin="8 16" />
            {#if d.comments.length === 0}
              <EmptyState icon="comment" title="No comments yet" body={d.viewer.isMember ? 'Be the first to reply.' : 'Join the group to comment.'} />
            {:else}
              {#each d.comments as node (node.comment.uri)}
                <CommentThread {node} onreply={(c) => d.viewer.posting.allowed && (replyTo = c)} {onperson} {onlink}
                  onmenu={(c) => (menu = { uri: c.comment.uri, hidden: c.comment.hidden, mine: c.author.did === d.viewer.did })} />
              {/each}
            {/if}
          </stackLayout>
        </scrollView>
        {#if d.viewer.isMember && !d.viewer.posting.allowed}
          <PostingNotice row={1} class="composer" posting={d.viewer.posting} {onsharelocation} {onopensettings} />
        {:else}
        <MessageComposer row={1} placeholder={replyTo ? `Reply to ${replyTo.author.displayName}` : 'Write a comment'}
          replyTo={replyTo ? { name: replyTo.author.displayName, text: replyTo.comment.text } : null}
          oncancelreply={() => (replyTo = null)}
          maxLength={LIMITS.commentTextMax}
          disabledReason={d.viewer.isMember ? '' : 'Only members of this group can comment.'}
          {searchUsers} {upload}
          onsend={async (draft) => { await oncomment(replyTo?.comment.uri ?? null, draft); replyTo = null; toast('Comment posted'); }} />
        {/if}
      </gridLayout>
    {/snippet}
  </StateView>
  {#snippet overlay()}
    {#if $source.status === 'ready'}
      <Sheet open={!!menu} items={menuItems($source.value)} onclose={() => (menu = null)} />
    {/if}
  {/snippet}
</Screen>
