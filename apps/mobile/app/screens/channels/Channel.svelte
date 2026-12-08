<!--
  A group channel: live chat, not encrypted, so moderators can act on it. Messages are grouped by
  day and by runs of one author; an "unread" divider marks where the person left off, and the view
  opens there. Long press a message for reply, report or hide.
-->
<script lang="ts">
  import { REPORT_REASONS, type MediaRef, type ReportReason, type UserSummary } from '@dogpark/shared';
  import type { ChannelMessageRow, UserRow } from '@dogpark/stdb';
  import { Dialogs, type ScrollView } from '@nativescript/core';
  import type { ChannelData, ContentDraft, PickedFile, Source, UploadProgress } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Sheet from '../../ui/Sheet.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import ChannelRun from '../../components/ChannelRun.svelte';
  import DayDivider from '../../components/DayDivider.svelte';
  import MessageComposer from '../../components/MessageComposer.svelte';
  import PostingNotice from '../../components/PostingNotice.svelte';
  import type { ShareLocationResult } from '@dogpark/client-core';
  import { groupMessages } from '../../lib/rows.ts';
  import { dayLabel } from '../../lib/format.ts';
  import { toast, toastError } from '../../ui/toast.ts';
  import type { MenuItem } from '../../ui/types.ts';
  import { nativeRef } from '../../ui/native-ref.ts';

  let {
    source,
    onretry,
    onperson,
    onlink,
    searchUsers,
    upload,
    onsend,
    onread,
    onhide,
    onreport,
    ongroup,
    onsharelocation,
    onopensettings,
  }: {
    source: Source<ChannelData>;
    onretry: () => void;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    searchUsers: (q: string) => Promise<UserSummary[]>;
    upload: (file: PickedFile, onProgress: (p: UploadProgress) => void) => Promise<MediaRef>;
    onsend: (draft: ContentDraft, replyTo: string | null) => Promise<void>;
    onread: (seq: number) => void;
    onhide: (uri: string, hidden: boolean) => Promise<void>;
    onreport: (uri: string, reason: ReportReason) => Promise<void>;
    ongroup: () => void;
    onsharelocation: () => Promise<ShareLocationResult>;
    onopensettings: () => void;
  } = $props();

  let replyTo = $state<ChannelMessageRow | null>(null);
  let menu = $state<ChannelMessageRow | null>(null);
  let scroller: ScrollView | undefined;
  let positioned = false;
  /** Where the "new messages" line sits: the read marker as it was when the channel opened. */
  let openedAtSeq = $state<number | null>(null);
  let markedSeq = 0;
  let shownCount = 0;

  const UNKNOWN: UserRow = { did: '', handle: 'unknown', displayName: 'Someone', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 };

  // Opens at the unread divider (or the bottom), once.
  $effect(() => {
    if ($source.status !== 'ready' || positioned) return;
    positioned = true;
    openedAtSeq = $source.value.lastReadSeq;
    shownCount = $source.value.messages.length;
    setTimeout(() => {
      const unread = scroller?.getViewById<import('@nativescript/core').View>('unread');
      const y = unread ? unread.getLocationRelativeTo(scroller!.content)?.y ?? 0 : (scroller?.scrollableHeight ?? 0);
      scroller?.scrollToVerticalOffset(Math.max(0, Math.min(y - 24, scroller.scrollableHeight)), false);
    }, 50);
  });

  // Everything that arrives while the channel is open has been seen: keep the read marker at the newest message.
  $effect(() => {
    if ($source.status !== 'ready') return;
    const d = $source.value;
    const newest = d.messages.reduce((n, m) => Math.max(n, m.seq), 0);
    if (newest > d.lastReadSeq && newest > markedSeq) {
      markedSeq = newest;
      onread(newest);
    }
  });

  // A new message at the bottom scrolls into view when the person is already near the bottom.
  $effect(() => {
    if ($source.status !== 'ready' || !positioned) return;
    const count = $source.value.messages.length;
    const newestIsLast = count > shownCount;
    shownCount = count;
    if (!newestIsLast || !scroller) return;
    const nearBottom = scroller.scrollableHeight - scroller.verticalOffset < 400;
    if (nearBottom) setTimeout(() => scroller?.scrollToVerticalOffset(scroller.scrollableHeight, true), 50);
  });

  async function report(m: ChannelMessageRow) {
    const labels: Record<ReportReason, string> = { spam: 'Spam', violation: 'Breaks the group rules', misleading: 'Misleading', nsfw: 'Not safe for work', rude: 'Rude or harassing', other: 'Something else' };
    const choice = await Dialogs.action({ title: 'Why are you reporting this?', cancelButtonText: 'Cancel', actions: REPORT_REASONS.map((r) => labels[r]) });
    const reason = REPORT_REASONS.find((r) => labels[r] === choice);
    if (!reason) return;
    try {
      await onreport(m.uri, reason);
      toast('Reported to the moderators');
    } catch (e) {
      toastError(e);
    }
  }

  function items(d: ChannelData): MenuItem[] {
    const m = menu;
    if (!m) return [];
    const list: MenuItem[] = [];
    if (d.viewer.isMember && !m.hidden) list.push({ icon: 'reply', label: 'Reply', ontap: () => (replyTo = m) });
    if (d.viewer.canModerate) list.push({ icon: 'hidden', label: m.hidden ? 'Unhide' : 'Hide from members', danger: !m.hidden, ontap: () => onhide(m.uri, !m.hidden).catch(toastError) });
    if (m.authorDid !== d.viewer.did) list.push({ icon: 'flag', label: 'Report', ontap: () => void report(m) });
    return list;
  }
</script>

<Screen title={$source.status === 'ready' ? `# ${$source.value.channel.name}` : 'Channel'} subtitle={$source.status === 'ready' ? $source.value.group.name : ''}
  actions={[{ icon: 'info', label: 'Group', ontap: ongroup }]}>
  <StateView state={$source} skeleton="chat" {onretry}>
    {#snippet ready(d: ChannelData)}
      {@const byUri = new Map(d.messages.map((m) => [m.uri, m]))}
      <gridLayout rows="*, auto">
        {#if d.messages.length === 0}
          <EmptyState row={0} icon="tag" title={`Welcome to #${d.channel.name}`} body={d.channel.description || 'This is the start of the channel. Say hello.'} />
        {:else}
          <scrollView row={0} {@attach nativeRef<ScrollView>((v) => (scroller = v))}>
            <stackLayout padding="8 0 12 0">
              {#if d.pager.hasMore}
                <Button text="Load older messages" variant="quiet" size="sm" horizontalAlignment="center" busy={d.pager.loadingMore} disabled={d.pager.loadingMore} ontap={d.pager.more} marginBottom={8} />
              {/if}
              {#each groupMessages(d.messages, openedAtSeq ?? d.lastReadSeq, (ms) => dayLabel(ms), d.viewer.did) as block (block.key)}
                {#if block.kind === 'day'}
                  <DayDivider label={block.label} />
                {:else if block.kind === 'unread'}
                  <stackLayout id="unread"><DayDivider label="New messages" unread={true} /></stackLayout>
                {:else}
                  <ChannelRun author={d.people[block.authorDid] ?? { ...UNKNOWN, did: block.authorDid }} flairs={d.flairs[block.authorDid] ?? []} messages={block.messages} {byUri}
                    onreply={(m) => d.viewer.isMember && d.viewer.posting.allowed && (replyTo = m)} {onperson} {onlink} onlongpress={(m) => (menu = m)} />
                {/if}
              {/each}
            </stackLayout>
          </scrollView>
        {/if}
        {#if d.viewer.isMember && !d.viewer.posting.allowed}
          <PostingNotice row={1} class="composer" posting={d.viewer.posting} {onsharelocation} {onopensettings} />
        {:else}
        <MessageComposer row={1} placeholder={`Message #${d.channel.name}`}
          replyTo={replyTo ? { name: d.people[replyTo.authorDid]?.displayName ?? 'Someone', text: replyTo.text } : null}
          oncancelreply={() => (replyTo = null)}
          disabledReason={d.viewer.isMember ? '' : 'Join the group to send messages.'}
          {searchUsers} {upload}
          onsend={async (draft) => { await onsend(draft, replyTo?.uri ?? null); replyTo = null; }} />
        {/if}
      </gridLayout>
    {/snippet}
  </StateView>
  {#snippet overlay()}
    {#if $source.status === 'ready'}
      <Sheet open={!!menu} items={items($source.value)} onclose={() => (menu = null)} />
    {/if}
  {/snippet}
</Screen>
