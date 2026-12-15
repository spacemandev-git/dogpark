<!--
  A live message list for channels and encrypted chats: grouped by day and by runs of one author,
  with an unread divider, reply previews, "load earlier" at the top and "jump to latest" when the
  person has scrolled up.
-->
<script lang="ts">
  import type { EncryptedMediaRef, ReportReason } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import { tick, untrack } from 'svelte';
  import Avatar from '../ui/Avatar.svelte';
  import { profilePath } from '../paths.ts';
  import Button from '../ui/Button.svelte';
  import Menu from '../ui/Menu.svelte';
  import type { MenuItem } from '../ui/types.ts';
  import Icon from '../icons/Icon.svelte';
  import { fullDateTime, timeOfDay } from '../format.ts';
  import { groupMessages, type MessageItem } from '../messages.ts';
  import type { People } from '../types.ts';
  import EmbedCard from './EmbedCard.svelte';
  import EncryptedAttachment from './EncryptedAttachment.svelte';
  import MediaGrid from './MediaGrid.svelte';
  import PersonName from './PersonName.svelte';
  import RichText from './RichText.svelte';

  interface Props {
    messages: readonly MessageItem[];
    people: People;
    viewerDid: string;
    flairsOf?: (did: string) => RoleRow[];
    /** Messages after this sequence number are new to the viewer. 0 hides the divider. */
    lastReadSeq?: number;
    hasOlder?: boolean;
    loadingOlder?: boolean;
    canModerate?: boolean;
    label: string;
    now?: number;
    onloadolder?: () => void;
    onreply?: (item: MessageItem) => void;
    ondelete?: (item: MessageItem) => void;
    onhide?: (item: MessageItem, hidden: boolean) => void;
    onreport?: (item: MessageItem, reason: ReportReason) => void;
    /** Encrypted chats: decrypts an attachment (or its thumbnail) on this device. */
    openAttachment?: (ref: EncryptedMediaRef, thumb: boolean) => Promise<Uint8Array>;
    /** Encrypted chats: sends a failed message again, or drops it. */
    onresend?: (clientId: string) => void;
    ondiscard?: (clientId: string) => void;
  }

  let {
    messages,
    people,
    viewerDid,
    flairsOf = () => [],
    lastReadSeq = 0,
    hasOlder = false,
    loadingOlder = false,
    canModerate = false,
    label,
    now,
    onloadolder,
    onreply,
    ondelete,
    onhide,
    onreport,
    openAttachment,
    onresend,
    ondiscard,
  }: Props = $props();

  const UNREADABLE = {
    locked: 'Unlock encrypted chats on this device to read this message.',
    noKey: "This message was sent before you joined this chat, so you can't read it.",
    corrupt: "This message can't be read on this device. It may have been sent to an earlier key of yours, or its key couldn't be checked.",
    waiting: 'Decrypting…',
  } as const;

  let scroller: HTMLDivElement | undefined = $state();
  let atBottom = $state(true);
  const days = $derived(groupMessages(messages, now));
  const firstUnread = $derived(lastReadSeq ? messages.find((m) => m.seq > lastReadSeq && m.authorDid !== viewerDid)?.seq ?? 0 : 0);
  const newCount = $derived(firstUnread ? messages.filter((m) => m.seq >= firstUnread).length : 0);

  function onscroll() {
    if (!scroller) return;
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  }

  function jumpToLatest() {
    scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
  }

  // Follow new messages only when the reader is already at the bottom; reading `atBottom` untracked
  // keeps scrolling itself from re-running this.
  $effect(() => {
    void messages.length;
    if (untrack(() => atBottom)) tick().then(() => scroller && (scroller.scrollTop = scroller.scrollHeight));
  });

  function menuFor(item: MessageItem): MenuItem[] {
    const items: MenuItem[] = [];
    if (onreply) items.push({ label: 'Reply', icon: 'reply', onselect: () => onreply(item) });
    if (item.authorDid === viewerDid && ondelete) items.push({ label: 'Delete message', icon: 'trash', danger: true, onselect: () => ondelete(item) });
    if (canModerate && onhide)
      items.push(item.hidden ? { label: 'Show message again', icon: 'show', onselect: () => onhide(item, false) } : { label: 'Hide message', icon: 'hide', onselect: () => onhide(item, true) });
    if (item.authorDid !== viewerDid && onreport) items.push({ label: 'Report message', icon: 'flag', onselect: () => onreport(item, 'other') });
    return items;
  }
</script>

<div class="wrap">
  <!-- The log scrolls on its own, so it takes focus for keyboard scrolling. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroller" bind:this={scroller} {onscroll} role="log" aria-label={label} aria-live="polite" tabindex="0">
    {#if hasOlder || loadingOlder}
      <div class="older"><Button size="sm" variant="ghost" loading={loadingOlder} onclick={onloadolder}>Load earlier messages</Button></div>
    {/if}
    {#each days as day (day.key)}
      <div class="day" role="separator" aria-label={day.label}><span>{day.label}</span></div>
      {#each day.runs as run, r (run.items[0]!.key)}
        {@const author = people.get(run.authorDid)}
        {@const mine = run.authorDid === viewerDid}
        {#if firstUnread && run.items[0]!.seq >= firstUnread && (r === 0 ? true : day.runs[r - 1]!.items[day.runs[r - 1]!.items.length - 1]!.seq < firstUnread)}
          <div class="unread" role="separator" aria-label="{newCount} new messages"><span>New</span></div>
        {/if}
        <div class={['run', { mine }]}>
          <Avatar name={author?.displayName ?? 'Someone'} seed={run.authorDid} src={author?.avatarUrl} size={36} href={author ? profilePath(author.handle) : undefined} />
          <div class="run-body">
            <div class="run-head">
              <PersonName user={author} flairs={flairsOf(run.authorDid)} maxFlairs={1} />
              <time datetime={new Date(run.items[0]!.createdAt).toISOString()} title={fullDateTime(run.items[0]!.createdAt)}>{timeOfDay(run.items[0]!.createdAt)}</time>
            </div>
            {#each run.items as item (item.key)}
              {@const menu = menuFor(item)}
              <div class={['msg', { hidden: item.hidden, pending: item.pending && !item.failed }]}>
                <div class="msg-content">
                  {#if item.replyTo}
                    <p class="reply-preview"><Icon name="reply" size={14} /><strong>{people.get(item.replyTo.authorDid)?.displayName ?? 'Someone'}</strong> {item.replyTo.text}</p>
                  {/if}
                  {#if item.deleted}
                    <p class="note">Message deleted</p>
                  {:else if item.unreadable}
                    <p class="note"><Icon name="lock" size={14} /> {item.unreadableReason ? UNREADABLE[item.unreadableReason] : 'This message was sent before this device had the chat key.'}</p>
                  {:else}
                    {#if item.hidden}<p class="note">Hidden by a moderator</p>{/if}
                    {#if item.text}<RichText text={item.text} facets={item.facets} {people} />{/if}
                    {#if item.media.length}<MediaGrid media={item.media} />{/if}
                    {#each item.encryptedMedia as file (file.id)}
                      {#if openAttachment}<EncryptedAttachment {file} open={openAttachment} />{/if}
                    {/each}
                    {#if item.embed}<EmbedCard embed={item.embed} />{/if}
                  {/if}
                  {#if item.failed}
                    <div class="failed" role="alert">
                      <span><Icon name="alert" size={14} /> Not sent. {item.failed.error}</span>
                      {#if onresend}<Button size="sm" variant="secondary" onclick={() => onresend(item.failed!.clientId)}>Try again</Button>{/if}
                      {#if ondiscard}<Button size="sm" variant="ghost" onclick={() => ondiscard(item.failed!.clientId)}>Discard</Button>{/if}
                    </div>
                  {:else if item.pending}
                    <span class="sending">Sending…{item.progress !== null && item.progress !== undefined && item.progress < 1 ? ` ${Math.round(item.progress * 100)}%` : ''}</span>
                  {/if}
                </div>
                {#if menu.length && !item.deleted && !item.pending}
                  <div class="msg-menu"><Menu label="Message options" items={menu} /></div>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/each}
    {/each}
  </div>
  {#if !atBottom}
    <div class="jump"><Button size="sm" variant="primary" icon="arrowDown" onclick={jumpToLatest}>Jump to latest</Button></div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .scroller {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-md) 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    border-radius: var(--radius-md);
  }
  .older {
    display: flex;
    justify-content: center;
  }
  .day,
  .unread {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    margin: var(--space-md) 0 var(--space-xs);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
  }
  .day::before,
  .day::after,
  .unread::before,
  .unread::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .day span {
    padding: 2px 10px;
    border-radius: var(--radius-pill);
    background: var(--surface-alt);
  }
  .unread {
    color: var(--danger);
  }
  .unread::before,
  .unread::after {
    background: var(--danger);
  }
  .run {
    display: flex;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-xs);
    border-radius: var(--radius-md);
  }
  .run-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .run-head {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 2px var(--space-sm);
    font-size: var(--text-sm);
  }
  .run-head time {
    color: var(--ink-soft);
    font-size: var(--text-xs);
  }
  .msg {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: var(--space-xs);
    border-radius: var(--radius-sm);
    padding: 2px var(--space-xs);
    margin: 0 calc(-1 * var(--space-xs));
  }
  .msg:hover,
  .msg:focus-within {
    background: var(--surface-alt);
  }
  .msg-content {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }
  .msg-menu {
    opacity: 0;
    margin: -6px 0;
  }
  .msg:hover .msg-menu,
  .msg:focus-within .msg-menu {
    opacity: 1;
  }
  @media (hover: none) {
    .msg-menu {
      opacity: 1;
    }
  }
  .msg.hidden .msg-content {
    opacity: 0.75;
  }
  .msg.pending {
    opacity: 0.7;
  }
  .reply-preview {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-xs);
    color: var(--ink-soft);
    border-left: 2px solid var(--control-line);
    padding-left: var(--space-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .note {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-sm);
    font-style: italic;
    color: var(--ink-soft);
  }
  .sending {
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .failed {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    font-size: var(--text-sm);
    color: var(--danger);
  }
  .jump {
    position: absolute;
    bottom: var(--space-md);
    left: 50%;
    translate: -50% 0;
  }
</style>
