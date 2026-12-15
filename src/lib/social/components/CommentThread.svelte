<!--
  A post's comments as a thread. Replies indent up to `VISUAL_DEPTH_MAX`; deeper replies stay at
  that indent so long threads remain readable on a phone. Recursive.
-->
<script lang="ts">
  import { LIMITS, type ReportReason, type UserSummary } from '@dogpark/shared';
  import type { RoleRow, UserRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import { profilePath } from '../paths.ts';
  import Button from '../ui/Button.svelte';
  import Menu from '../ui/Menu.svelte';
  import type { MenuItem } from '../ui/types.ts';
  import { fullDateTime, relativeTime } from '../format.ts';
  import { VISUAL_DEPTH_MAX, type CommentNode } from '../comments.ts';
  import { parseEmbed, parseFacets, parseMedia } from '../rows.ts';
  import { afterSend } from '../send.ts';
  import type { ComposerSubmit, People, SendResult } from '../types.ts';
  import Composer from './Composer.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import EmbedCard from './EmbedCard.svelte';
  import MediaGrid from './MediaGrid.svelte';
  import PersonName from './PersonName.svelte';
  import ReportDialog from './ReportDialog.svelte';
  import RichText from './RichText.svelte';
  import Self from './CommentThread.svelte';

  interface Props {
    nodes: readonly CommentNode[];
    people: People;
    flairsOf: (did: string) => RoleRow[];
    viewerDid: string;
    canModerate?: boolean;
    canReply?: boolean;
    mentionResults?: readonly UserSummary[];
    now?: number;
    onreply?: (parentUri: string, draft: ComposerSubmit) => SendResult;
    onmentionquery?: (query: string) => void;
    ondelete?: (uri: string) => void;
    onhide?: (uri: string, hidden: boolean) => void;
    onreport?: (uri: string, report: { reason: ReportReason; text: string }) => void;
  }

  let props: Props = $props();
  const { nodes, people, flairsOf, viewerDid, canModerate = false, canReply = true, mentionResults = [], now, onreply, onmentionquery, ondelete, onhide, onreport } = $derived(props);

  let replyTo = $state<string | null>(null);
  let deleting = $state<string | null>(null);
  let reporting = $state<string | null>(null);
  let confirmOpen = $state(false);
  let reportOpen = $state(false);

  function itemsFor(node: CommentNode, author: UserRow | undefined): MenuItem[] {
    const c = node.comment;
    const items: MenuItem[] = [];
    if (c.authorDid === viewerDid && ondelete)
      items.push({
        label: 'Delete comment',
        icon: 'trash',
        danger: true,
        onselect: () => {
          deleting = c.uri;
          confirmOpen = true;
        },
      });
    if (canModerate && onhide)
      items.push(c.hidden ? { label: 'Show comment again', icon: 'show', onselect: () => onhide(c.uri, false) } : { label: 'Hide comment', icon: 'hide', onselect: () => onhide(c.uri, true) });
    if (c.authorDid !== viewerDid && onreport)
      items.push({
        label: `Report ${author?.displayName ?? 'comment'}`,
        icon: 'flag',
        onselect: () => {
          reporting = c.uri;
          reportOpen = true;
        },
      });
    return items;
  }
</script>

<ul class="thread" role="list">
  {#each nodes as node (node.comment.uri)}
    {@const c = node.comment}
    {@const author = people.get(c.authorDid)}
    {@const menu = itemsFor(node, author)}
    {@const media = parseMedia(c.media)}
    {@const embed = parseEmbed(c.embed)}
    <li class={['comment', { hidden: c.hidden }]}>
      <div class="body">
        <Avatar name={author?.displayName ?? 'Someone'} seed={c.authorDid} src={author?.avatarUrl} size={32} href={author ? profilePath(author.handle) : undefined} />
        <div class="content">
          <div class="bubble">
            <div class="head">
              <PersonName user={author} flairs={flairsOf(c.authorDid)} maxFlairs={1} />
              <time class="time" datetime={new Date(c.createdAt).toISOString()} title={fullDateTime(c.createdAt)}>{relativeTime(c.createdAt, now)}</time>
            </div>
            {#if c.hidden}<p class="hidden-note">Hidden by a moderator. Only moderators and the author see this.</p>{/if}
            <RichText text={c.text} facets={parseFacets(c.facets)} {people} />
            {#if media.length}<MediaGrid {media} />{/if}
            {#if embed}<EmbedCard {embed} />{/if}
          </div>
          <div class="actions">
            {#if canReply && onreply}
              <Button variant="ghost" size="sm" icon="reply" onclick={() => (replyTo = replyTo === c.uri ? null : c.uri)} aria-expanded={replyTo === c.uri}>Reply</Button>
            {/if}
            {#if menu.length}<Menu label="Comment options" items={menu} align="start" />{/if}
          </div>
          {#if replyTo === c.uri && onreply}
            <Composer
              variant="inline"
              label="Reply to {author?.displayName ?? 'this comment'}"
              placeholder="Write a reply…"
              submitLabel="Reply"
              maxLength={LIMITS.commentTextMax}
              {mentionResults}
              {onmentionquery}
              autofocus
              onsubmit={(draft) => afterSend(onreply(c.uri, draft), () => (replyTo = null))}
            />
          {/if}
        </div>
      </div>
      {#if node.children.length}
        <div class={['children', { indent: node.indent < VISUAL_DEPTH_MAX }]}>
          <Self {...props} nodes={node.children} />
        </div>
      {/if}
    </li>
  {/each}
</ul>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Delete this comment?"
  body="Replies to it stay, under a note that the comment was deleted. This cannot be undone."
  confirmLabel="Delete comment"
  onconfirm={() => deleting && ondelete?.(deleting)}
/>
{#if onreport}
  <ReportDialog bind:open={reportOpen} what="this comment" onsubmit={(r) => reporting && onreport(reporting, r)} />
{/if}

<style>
  .thread {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .body {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-start;
  }
  .content {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .bubble {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .hidden .bubble {
    background: transparent;
    border: 1px dashed var(--control-line);
  }
  .hidden-note {
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
  }
  .head {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 2px var(--space-sm);
    font-size: var(--text-sm);
  }
  .time {
    color: var(--ink-soft);
    font-size: var(--text-xs);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .children {
    margin-top: var(--space-md);
  }
  .children.indent {
    margin-left: 16px;
    padding-left: var(--space-md);
    border-left: 2px solid var(--line);
  }
  @media (min-width: 600px) {
    .children.indent {
      margin-left: 15px;
      padding-left: var(--space-lg);
    }
  }
</style>
