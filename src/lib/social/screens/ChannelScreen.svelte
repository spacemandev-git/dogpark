<!-- A group's live chat channel: the message list and a composer with replies, mentions and attachments. -->
<script lang="ts">
  import { LIMITS, hasPower } from '@dogpark/shared';
  import type { ChannelMessageRow, ChannelRow, GroupRow, RoleRow } from '@dogpark/index';
  import EmptyState from '../ui/EmptyState.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Icon from '../icons/Icon.svelte';
  import Composer from '../components/Composer.svelte';
  import MessageList from '../components/MessageList.svelte';
  import { channelItems, type MessageItem } from '../messages.ts';
  import { channelPath, groupPath } from '../paths.ts';
  import { postingFor } from '../rows.ts';
  import { afterSend } from '../send.ts';
  import type { ComposerKit, ComposerSubmit, GroupView, LoadStatus, People, SendResult, Viewer } from '../types.ts';

  interface Props {
    group: GroupRow;
    view: GroupView;
    channel: ChannelRow;
    viewer: Viewer;
    people: People;
    messages: readonly ChannelMessageRow[];
    status: LoadStatus;
    lastReadSeq: number;
    hasOlder?: boolean;
    loadingOlder?: boolean;
    flairsOf: (did: string) => RoleRow[];
    composer: ComposerKit;
    now?: number;
    onsend: (draft: ComposerSubmit) => SendResult;
    onloadolder: () => void;
    ondelete: (uri: string) => void;
    onhide: (uri: string, hidden: boolean) => void;
    onreport: (uri: string) => void;
    onretry: () => void;
  }

  let { group, view, channel, viewer, people, messages, status, lastReadSeq, hasOlder = false, loadingOlder = false, flairsOf, composer, now, onsend, onloadolder, ondelete, onhide, onreport, onretry }: Props = $props();
  let draft = $state('');
  let replyTo = $state<MessageItem | null>(null);
  const items = $derived(channelItems(messages));
  const canManage = $derived(hasPower(view.powers, 'manageChannels'));
  // Seeing a channel is what its read roles decide; writing in it is also held to the group's area.
  const posting = $derived(postingFor(view, viewer));
</script>

<div class="channel">
  <header class="head">
    <IconButton icon="chevronLeft" label="Back to {group.name}" href={groupPath(group.handle, 'channels')} variant="secondary" />
    <span class="hash"><Icon name="hash" /></span>
    <div class="titles">
      <h1>{channel.name}</h1>
      <p><a href={groupPath(group.handle)}>{group.name}</a>{#if channel.description}{' · '}{channel.description}{/if}</p>
    </div>
    {#if canManage}<IconButton icon="settings" label="Channel settings" href="{channelPath(group.handle, channel.id)}/edit" />{/if}
  </header>

  {#if status === 'loading'}
    <div class="sk" aria-busy="true">
      {#each { length: 5 }, i (i)}<div class="row"><Skeleton circle width="36px" /><Skeleton lines={2} /></div>{/each}
    </div>
  {:else if status === 'error'}
    <InlineError message="Messages could not be loaded." {onretry} />
  {:else if items.length === 0}
    <div class="empty"><EmptyState icon="chat" title="Say hello" body="This is the start of #{channel.name}. Messages here are visible to {group.visibility === 'private' ? 'members' : 'members of the channel'}." /></div>
  {:else}
    <MessageList
      messages={items}
      {people}
      viewerDid={viewer.user.did}
      {flairsOf}
      {lastReadSeq}
      {hasOlder}
      {loadingOlder}
      canModerate={hasPower(view.powers, 'moderate')}
      label="Messages in #{channel.name}"
      {now}
      {onloadolder}
      onreply={posting.allowed ? (item) => (replyTo = item) : undefined}
      ondelete={(item) => ondelete(item.ref)}
      onhide={(item, hidden) => onhide(item.ref, hidden)}
      onreport={(item) => onreport(item.ref)}
    />
  {/if}

  <div class="composer">
    <Composer
      {...composer}
      variant="chat"
      bind:value={draft}
      label="Message #{channel.name}"
      placeholder="Message #{channel.name}"
      submitLabel="Send"
      maxLength={LIMITS.messageTextMax}
      {posting}
      replyingTo={replyTo ? { name: people.get(replyTo.authorDid)?.displayName ?? 'Someone', excerpt: replyTo.text } : null}
      oncancelreply={() => (replyTo = null)}
      onsubmit={(d) =>
        afterSend(onsend({ ...d, replyTo: replyTo?.ref }), () => {
          draft = '';
          replyTo = null;
        })}
    />
  </div>
</div>

<style>
  .channel {
    display: flex;
    flex-direction: column;
    /* --site-nav: the site's nav above. --pwa-top: the room kept for the app's "new version" card
       while it is up (PwaLayer). */
    height: calc(100dvh - var(--site-nav) - 48px - 2 * var(--space-lg) - var(--pwa-top, 0px));
    min-height: 420px;
  }
  @media (max-width: 899px) {
    .channel {
      height: calc(100dvh - var(--site-nav) - 72px - 2 * var(--space-lg) - env(safe-area-inset-bottom) - var(--pwa-top, 0px));
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding-bottom: var(--space-md);
    border-bottom: 1px solid var(--line);
  }
  .hash {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-md);
    background: var(--accent-mint-fill);
    color: var(--accent-mint-ink);
    flex: none;
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  h1 {
    font-size: var(--text-xl);
  }
  .titles p {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sk,
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg) 0;
    justify-content: center;
  }
  .sk {
    justify-content: flex-end;
  }
  .composer {
    padding-top: var(--space-sm);
  }
</style>
