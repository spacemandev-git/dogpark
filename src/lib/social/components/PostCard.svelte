<!--
  One post in a feed or on its page. Authors can edit and delete; holders of `moderate` can hide or
  restore; anyone else can report. Hidden posts are only ever passed to their author and moderators.
  A poll shows under its question (the text); editing the text leaves the poll as it was.
-->
<script lang="ts">
  import { LIMITS, parsePoll, parseTally, type ReportReason } from '@dogpark/shared';
  import type { GroupRow, RoleRow, UserRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import { profilePath } from '../paths.ts';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import Menu from '../ui/Menu.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import type { MenuItem } from '../ui/types.ts';
  import Icon from '../icons/Icon.svelte';
  import { fullDateTime, plural, relativeTime } from '../format.ts';
  import { parseEmbed, parseFacets, parseMedia } from '../rows.ts';
  import type { People, PostItem } from '../types.ts';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import EmbedCard from './EmbedCard.svelte';
  import MediaGrid from './MediaGrid.svelte';
  import PersonName from './PersonName.svelte';
  import PollBlock from './PollBlock.svelte';
  import ReportDialog from './ReportDialog.svelte';
  import RichText from './RichText.svelte';

  interface Props {
    post: PostItem;
    author?: UserRow;
    flairs?: readonly RoleRow[];
    /** Shown on the home feed, where posts come from many groups. */
    group?: GroupRow;
    groupHref?: string;
    href: string;
    people?: People;
    isAuthor?: boolean;
    canModerate?: boolean;
    /** On the post's own page the text is not clamped and the title is not a link. */
    full?: boolean;
    now?: number;
    onedit?: (text: string) => void;
    ondelete?: () => void;
    onhide?: (hidden: boolean) => void;
    onreport?: (report: { reason: ReportReason; text: string }) => void;
    /** Omitted when the viewer cannot vote (not a member): a poll then shows its results. */
    onvote?: (option: number | null) => Promise<boolean> | boolean | void;
  }

  let {
    post,
    author,
    flairs = [],
    group,
    groupHref,
    href,
    people,
    isAuthor = false,
    canModerate = false,
    full = false,
    now,
    onedit,
    ondelete,
    onhide,
    onreport,
    onvote,
  }: Props = $props();

  const facets = $derived(parseFacets(post.facets));
  const media = $derived(parseMedia(post.media));
  const embed = $derived(parseEmbed(post.embed));
  const poll = $derived(parsePoll(post.poll));
  const tally = $derived(poll ? parseTally(post.pollTally, poll.options.length) : []);
  let editing = $state(false);
  let draft = $state('');
  let confirmDelete = $state(false);
  let reporting = $state(false);

  const menuItems = $derived.by(() => {
    const items: MenuItem[] = [];
    if (isAuthor && onedit)
      items.push({
        label: 'Edit post',
        icon: 'edit',
        onselect: () => {
          draft = post.text;
          editing = true;
        },
      });
    if (isAuthor && ondelete) items.push({ label: 'Delete post', icon: 'trash', danger: true, onselect: () => (confirmDelete = true) });
    if (canModerate && onhide)
      items.push(
        post.hidden
          ? { label: 'Show post again', icon: 'show', onselect: () => onhide(false) }
          : { label: 'Hide from the group', icon: 'hide', onselect: () => onhide(true) },
      );
    if (!isAuthor && onreport) items.push({ label: 'Report post', icon: 'flag', onselect: () => (reporting = true) });
    return items;
  });
</script>

<article class={['post', { hidden: post.hidden }]} aria-labelledby="post-{post.seq}-{post.groupDid}">
  {#if post.hidden}
    <Banner tone="warning" icon="hide" title="Hidden by a moderator">
      {isAuthor ? 'Only you and the moderators can see this post.' : 'Members do not see this post. Only moderators and its author can.'}
    </Banner>
  {/if}
  <header>
    <Avatar name={author?.displayName ?? 'Someone'} seed={post.authorDid} src={author?.avatarUrl} size={44} href={author ? profilePath(author.handle) : undefined} />
    <div class="who">
      <span id="post-{post.seq}-{post.groupDid}"><PersonName user={author} {flairs} /></span>
      <span class="meta">
        {#if group}
          <a class="group-link" href={groupHref}>{group.name}</a>
          <span aria-hidden="true">·</span>
        {/if}
        <a class="time" {href} title={fullDateTime(post.createdAt)}><time datetime={new Date(post.createdAt).toISOString()}>{relativeTime(post.createdAt, now)}</time></a>
        {#if post.editedAt}<span aria-hidden="true">·</span><span title="Edited {fullDateTime(post.editedAt)}">edited</span>{/if}
      </span>
    </div>
    {#if menuItems.length}<Menu label="Post options" items={menuItems} />{/if}
  </header>

  {#if editing}
    <form
      class="edit"
      onsubmit={(e) => {
        e.preventDefault();
        onedit?.(draft.trim());
        editing = false;
      }}
    >
      <TextArea label={poll ? 'Edit your question' : 'Edit your post'} hint={poll ? 'The poll’s options cannot be changed.' : undefined} hideLabel bind:value={draft} rows={4} maxlength={LIMITS.postTextMax} />
      <div class="row edit-actions">
        <Button variant="ghost" size="sm" onclick={() => (editing = false)}>Cancel</Button>
        <Button variant="primary" size="sm" type="submit" disabled={!draft.trim()}>Save</Button>
      </div>
    </form>
  {:else if post.text}
    <RichText text={post.text} {facets} {people} clamp={full ? undefined : 8} />
  {/if}

  {#if poll}<PollBlock {poll} {tally} myVote={post.myVote ?? null} {now} {onvote} />{/if}
  {#if media.length}<MediaGrid {media} />{/if}
  {#if embed}<EmbedCard {embed} />{/if}

  {#if !full}
    <footer>
      <a class="comments" {href}>
        <Icon name="chat" size={18} />
        {post.commentCount ? plural(post.commentCount, 'comment') : 'Comment'}
      </a>
    </footer>
  {/if}
</article>

<ConfirmDialog
  bind:open={confirmDelete}
  title="Delete this post?"
  body="The post and its comments will be removed from the group. This cannot be undone."
  confirmLabel="Delete post"
  onconfirm={() => ondelete?.()}
/>
{#if onreport}<ReportDialog bind:open={reporting} what="this post" onsubmit={onreport} />{/if}

<style>
  .post {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    min-width: 0;
  }
  .post.hidden {
    border-style: dashed;
    border-color: var(--control-line);
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: var(--space-md);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .meta a {
    color: var(--ink-soft);
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    min-height: 24px;
  }
  .meta a:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  .meta .group-link {
    color: var(--ink);
    font-weight: var(--weight-semibold);
  }
  footer {
    display: flex;
    gap: var(--space-sm);
    border-top: 1px solid var(--line);
    padding-top: var(--space-sm);
    margin-bottom: calc(-1 * var(--space-sm));
  }
  .comments {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
    padding: 0 var(--space-md);
    margin-left: calc(-1 * var(--space-md));
    border-radius: var(--radius-pill);
    color: var(--ink-soft);
    font-weight: var(--weight-bold);
    text-decoration: none;
  }
  .comments:hover {
    background: var(--surface-alt);
    color: var(--ink);
  }
  .edit {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .edit-actions {
    justify-content: flex-end;
  }
</style>
