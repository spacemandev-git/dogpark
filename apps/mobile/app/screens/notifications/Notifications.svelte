<!--
  Notifications: new posts, mentions, replies, join requests and approvals, invites, role changes,
  events (new, changed, cancelled, reminders, RSVPs) and chats, newest first. Unread ones are tinted. Tapping one opens what it is about; opening the tab
  marks them read.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { NotificationKind } from '@dogpark/shared';
  import type { NotificationItem, NotificationsData, Source } from '../../data/types.ts';
  import { currentTab } from '../../nav/nav.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import type { IconName } from '../../ui/icons.ts';
  import { ago } from '../../lib/format.ts';

  let { source, onretry, onopen, onreadall }: {
    source: Source<NotificationsData>;
    onretry: () => void;
    onopen: (n: NotificationItem) => void;
    onreadall: (upToId: bigint) => void;
  } = $props();

  const ICON: Record<NotificationKind, IconName> = {
    mention: 'tag', comment: 'comment', reply: 'reply', joinRequest: 'howToReg', joinApproved: 'checkCircle', invite: 'mail',
    roleChanged: 'badge', eventCreated: 'event', eventRsvpDecision: 'event', eventReminder: 'schedule', chatMessage: 'lock', chatAdded: 'chat',
    post: 'forum', eventUpdated: 'edit', eventCancelled: 'cancel', eventRsvp: 'howToReg',
  };

  function sentence(n: NotificationItem): string {
    const who = n.actor?.displayName ?? 'Someone';
    const where = n.group?.name ?? 'a group';
    switch (n.notification.kind as NotificationKind) {
      case 'mention': return `${who} mentioned you in ${where}`;
      case 'comment': return `${who} commented on your post in ${where}`;
      case 'reply': return `${who} replied to your comment in ${where}`;
      case 'joinRequest': return `${who} asked to join ${where}`;
      case 'joinApproved': return `You are now a member of ${where}`;
      case 'invite': return `${who} invited you to join ${where}`;
      case 'roleChanged': return `Your roles in ${where} changed`;
      case 'eventCreated': return `New event in ${where}`;
      case 'eventRsvpDecision': return `A host answered your RSVP in ${where}`;
      case 'eventReminder': return `Reminder: an event in ${where} is coming up`;
      case 'post': return `${who} posted in ${where}`;
      case 'eventUpdated': return `An event you RSVPed to in ${where} changed`;
      case 'eventCancelled': return `An event you RSVPed to in ${where} was cancelled`;
      case 'eventRsvp': return `${who} RSVPed to an event you host in ${where}`;
      case 'chatMessage': return `New encrypted message from ${who}`;
      case 'chatAdded': return `${who} added you to a chat`;
      default: return 'Something happened in your groups';
    }
  }

  // Marks what is unread as read once it has been on screen a moment, so the tab badge clears.
  // Runs again for notifications that arrive while the tab is open.
  let marked = 0n;
  $effect(() => {
    if ($currentTab !== 'notifications' || $source.status !== 'ready') return;
    const unread = $source.value.items.filter((n) => !n.notification.readAt);
    if (unread.length === 0) return;
    const newest = unread.reduce((max, n) => (n.notification.id > max ? n.notification.id : max), 0n);
    if (newest <= marked) return;
    const timer = setTimeout(() => {
      marked = newest;
      onreadall(newest);
    }, 1500);
    return () => clearTimeout(timer);
  });
</script>

<Screen title="Notifications" large={true} lead="none">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: NotificationsData)}
      {@const list = d.items}
      {#if list.length === 0}
        <EmptyState icon="notifications" title="You are all caught up" body="Mentions, replies, invites and event updates will show up here. Each group, chat and event has its own notification settings." />
      {:else}
        <scrollView>
          <stackLayout paddingBottom={24}>
            {#each list as n (String(n.notification.id))}
              {@const unread = !n.notification.readAt}
              <gridLayout rows="auto" columns="auto, *, auto" class="row {unread ? 'tint' : ''}" ontap={() => onopen(n)} accessible={true} accessibilityRole={AccessibilityRole.Button}
                accessibilityLabel={`${unread ? 'Unread. ' : ''}${sentence(n)}. ${n.notification.preview}. ${ago(n.notification.createdAt)} ago`}>
                <gridLayout col={0} width={44} height={44}>
                  {#if n.actor}
                    <Avatar name={n.actor.displayName} id={n.actor.did} src={n.actor.avatarUrl} size={44} />
                  {:else}
                    <Avatar name={n.group?.name ?? 'Dog Park'} id={n.group?.did ?? 'dogpark'} src={n.group?.avatarUrl ?? ''} size={44} square={true} />
                  {/if}
                  <stackLayout width={22} height={22} borderRadius={11} class="surface" horizontalAlignment="right" verticalAlignment="bottom" marginRight={-4} marginBottom={-4}>
                    <Icon name={ICON[n.notification.kind as NotificationKind] ?? 'notifications'} size={14} class="brand" horizontalAlignment="center" verticalAlignment="middle" />
                  </stackLayout>
                </gridLayout>
                <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                  <label text={sentence(n)} class="ink {unread ? 'w-bold' : ''}" textWrap={true} />
                  {#if n.notification.preview && n.notification.kind !== 'chatMessage'}
                    <label text={n.notification.preview} class="caption soft" maxLines={2} textWrap={true} />
                  {/if}
                </stackLayout>
                <label col={2} text={ago(n.notification.createdAt)} class="caption faint" verticalAlignment="top" marginLeft={8} />
              </gridLayout>
            {/each}
            {#if d.pager.hasMore}
              <Button text="Show older notifications" variant="quiet" size="sm" horizontalAlignment="center" marginTop={8} busy={d.pager.loadingMore} disabled={d.pager.loadingMore} ontap={d.pager.more} />
            {/if}
          </stackLayout>
        </scrollView>
      {/if}
    {/snippet}
  </StateView>
</Screen>
