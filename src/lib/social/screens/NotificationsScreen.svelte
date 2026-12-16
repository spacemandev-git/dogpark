<!-- Notifications, newest first, each saying who did what where, with unread ones marked. -->
<script lang="ts">
  import type { NotificationKind } from '@dogpark/shared';
  import type { NotificationRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import { communityName } from '../community.svelte.ts';
  import InlineError from '../ui/InlineError.svelte';
  import LoadMore from '../ui/LoadMore.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import PageHeader from '../components/PageHeader.svelte';
  import { fullDateTime, relativeTime } from '../format.ts';
  import type { LoadStatus, People } from '../types.ts';

  interface Props {
    notifications: readonly NotificationRow[];
    status: LoadStatus;
    people: People;
    groupName: (did: string) => string;
    hrefOf: (n: NotificationRow) => string;
    hasMore?: boolean;
    loadingMore?: boolean;
    now?: number;
    onmarkallread: () => void;
    onloadmore: () => void;
    onretry: () => void;
  }

  let { notifications, status, people, groupName, hrefOf, hasMore = false, loadingMore = false, now, onmarkallread, onloadmore, onretry }: Props = $props();
  const unread = $derived(notifications.filter((n) => !n.readAt).length);
  const sorted = $derived([...notifications].sort((a, b) => b.createdAt - a.createdAt));

  const ICON: Record<NotificationKind, IconName> = {
    mention: 'at',
    comment: 'chat',
    reply: 'reply',
    joinRequest: 'userPlus',
    joinApproved: 'checkCircle',
    invite: 'mail',
    roleChanged: 'shield',
    eventCreated: 'calendar',
    eventRsvpDecision: 'ticket',
    eventReminder: 'clock',
    chatMessage: 'lock',
    chatAdded: 'groups',
    post: 'edit',
    eventUpdated: 'refresh',
    eventCancelled: 'xCircle',
    eventRsvp: 'userPlus',
    groupDeleted: 'trash',
    accountRequest: 'userPlus',
  };

  /** `preview` is the group's name, then `: <reason>` when the community's admins gave one. */
  function deletedSentence(who: string, preview: string): string {
    const cut = preview.indexOf(': ');
    if (cut < 0) return `${preview || 'A group you were in'} was deleted by ${who}`;
    return `${preview.slice(0, cut)} was deleted by ${who}. Their reason: “${preview.slice(cut + 2)}”`;
  }

  function sentence(n: NotificationRow): string {
    const who = people.get(n.actorDid)?.displayName ?? 'Someone';
    const group = n.groupDid ? groupName(n.groupDid) : '';
    switch (n.kind as NotificationKind) {
      case 'mention':
        return `${who} mentioned you in ${group}`;
      case 'comment':
        return `${who} commented on your post in ${group}`;
      case 'reply':
        return `${who} replied to your comment in ${group}`;
      case 'joinRequest':
        return `${who} asked to join ${group}`;
      case 'joinApproved':
        return `You're in! You joined ${group}`;
      case 'invite':
        return `${who} invited you to join ${group}`;
      case 'roleChanged':
        return `Your roles in ${group} changed`;
      case 'eventCreated':
        return `New event in ${group}`;
      case 'eventRsvpDecision':
        return `A host answered your RSVP`;
      case 'eventReminder':
        return group ? `Coming up soon in ${group}` : 'An event you are going to is coming up soon';
      case 'post':
        return `${who} posted in ${group}`;
      case 'eventUpdated':
        return `An event in ${group} was changed`;
      case 'eventCancelled':
        return `An event in ${group} was canceled`;
      case 'eventRsvp':
        return `New RSVP from ${who} in ${group}`;
      case 'chatMessage':
        return `New message from ${who}`;
      case 'chatAdded':
        return `${who} added you to a chat`;
      case 'groupDeleted':
        return deletedSentence(who, n.preview);
      case 'accountRequest':
        return `Someone asked for an account in ${group}`;
      default:
        return 'Something happened';
    }
  }
</script>

<PageHeader title="Notifications">
  {#snippet actions()}{#if unread}<Button size="sm" icon="check" onclick={onmarkallread}>Mark all read</Button>{/if}{/snippet}
</PageHeader>

{#if status === 'loading'}
  <div class="stack" aria-busy="true">{#each { length: 6 }, i (i)}<div class="row"><Skeleton circle width="44px" /><Skeleton lines={2} /></div>{/each}</div>
{:else if status === 'error'}
  <InlineError message="Notifications could not be loaded." {onretry} />
{:else if sorted.length === 0}
  <EmptyState icon="bell" title="You're all caught up" body="Mentions, replies, invites and event updates show up here." />
{:else}
  <ul class="list" role="list">
    {#each sorted as n (n.id)}
      {@const actor = people.get(n.actorDid)}
      <li>
        <a class={['item', { unread: !n.readAt }]} href={hrefOf(n)}>
          <span class="avatar">
            <Avatar name={actor?.displayName ?? communityName()} seed={n.actorDid || n.groupDid} src={actor?.avatarUrl} size={44} />
            <span class="kind"><Icon name={ICON[n.kind as NotificationKind] ?? 'bell'} size={14} /></span>
          </span>
          <span class="text">
            <span class="sentence">{sentence(n)}{#if !n.readAt}<span class="visually-hidden"> (unread)</span>{/if}</span>
            {#if n.preview}<span class="preview">{n.preview}</span>{/if}
            <time class="time" datetime={new Date(n.createdAt).toISOString()} title={fullDateTime(n.createdAt)}>{relativeTime(n.createdAt, now)}</time>
          </span>
          {#if !n.readAt}<span class="dot" aria-hidden="true"></span>{/if}
        </a>
      </li>
    {/each}
  </ul>
  <LoadMore {hasMore} loading={loadingMore} label="Show older" onclick={onloadmore} />
{/if}

<style>
  .list {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    overflow: hidden;
  }
  .list li + li {
    border-top: 1px solid var(--line);
  }
  .item {
    display: flex;
    gap: var(--space-md);
    align-items: flex-start;
    padding: var(--space-md) var(--space-lg);
    color: var(--ink);
    text-decoration: none;
  }
  .item:hover {
    background: var(--surface-alt);
  }
  .item:focus-visible {
    outline-offset: -3px;
  }
  .item.unread {
    background: color-mix(in srgb, var(--primary) 35%, var(--surface));
  }
  .avatar {
    position: relative;
  }
  .kind {
    position: absolute;
    right: -4px;
    bottom: -4px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink-soft);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sentence {
    font-weight: var(--weight-semibold);
  }
  .unread .sentence {
    font-weight: 800;
  }
  .preview {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .time {
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--primary-strong);
    margin-top: 8px;
    flex: none;
  }
</style>
