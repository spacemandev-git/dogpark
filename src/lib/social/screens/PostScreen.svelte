<!-- A post on its own page with its whole comment thread and a comment composer. -->
<script lang="ts">
  import { LIMITS, hasPower, type ReportReason } from '@dogpark/shared';
  import type { CommentRow, GroupRow, RoleRow } from '@dogpark/index';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import CommentThread from '../components/CommentThread.svelte';
  import Composer from '../components/Composer.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import PostCard from '../components/PostCard.svelte';
  import { buildCommentTree, countComments } from '../comments.ts';
  import { groupPath, postPath } from '../paths.ts';
  import { postingFor } from '../rows.ts';
  import { plural } from '../format.ts';
  import type { PostActions } from '../actions.ts';
  import { afterSend } from '../send.ts';
  import type { ComposerKit, ComposerSubmit, GroupView, LoadStatus, People, PostItem, SendResult, Viewer } from '../types.ts';

  interface Props {
    group: GroupRow;
    view: GroupView | null;
    viewer: Viewer;
    people: People;
    /** Null while loading, or when the post is gone or not readable. */
    post: PostItem | null;
    status: LoadStatus;
    comments: readonly CommentRow[];
    commentsStatus: LoadStatus;
    flairsOf: (did: string) => RoleRow[];
    composer: ComposerKit;
    actions: PostActions;
    now?: number;
    oncomment: (draft: ComposerSubmit & { parentUri?: string }) => SendResult;
    ondeletecomment: (uri: string) => void;
    onhidecomment: (uri: string, hidden: boolean) => void;
    onreportcomment: (uri: string, report: { reason: ReportReason; text: string }) => void;
    onretry: () => void;
  }

  let { group, view, viewer, people, post, status, comments, commentsStatus, flairsOf, composer, actions, now, oncomment, ondeletecomment, onhidecomment, onreportcomment, onretry }: Props = $props();
  let draft = $state('');
  const tree = $derived(buildCommentTree(comments));
  const isMember = $derived(view?.status === 'member');
  const canModerate = $derived(hasPower(view?.powers, 'moderate'));
  // Members outside the group's area read along: no comments or replies (their own stay editable).
  const posting = $derived(view && isMember ? postingFor(view, viewer) : null);
  const canWrite = $derived(!!posting?.allowed);
</script>

<PageHeader title="Post" subtitle={group.name} back={{ href: groupPath(group.handle), label: `Back to ${group.name}` }} />

{#if status === 'loading'}
  <div class="stack" aria-busy="true"><Skeleton height="220px" radius="var(--radius-lg)" /><Skeleton lines={3} /></div>
{:else if status === 'error'}
  <InlineError message="This post could not be loaded." {onretry} />
{:else if !post}
  <EmptyState icon="xCircle" title="This post isn't available" body="It may have been deleted, or it's in a private group you aren't a member of." />
{:else}
  <div class="stack">
    <PostCard
      {post}
      author={people.get(post.authorDid)}
      flairs={flairsOf(post.authorDid)}
      href={postPath(group.handle, post.uri)}
      {people}
      {now}
      full
      isAuthor={post.authorDid === viewer.user.did}
      {canModerate}
      onedit={(text) => actions.onedit(post.uri, text)}
      ondelete={() => actions.ondelete(post.uri)}
      onhide={(hidden) => actions.onhide(post.uri, hidden)}
      onreport={isMember ? (r) => actions.onreport(group.did, post.uri, r) : undefined}
      onvote={isMember ? (option) => actions.onvote(post.uri, option) : undefined}
    />

    <section class="comments stack" aria-labelledby="comments-title">
      <h2 id="comments-title" class="section-title">{comments.length ? plural(countComments(tree), 'comment') : 'Comments'}</h2>
      {#if isMember}
        <Composer
          {...composer}
          variant="inline"
          bind:value={draft}
          label="Write a comment"
          placeholder="Write a comment…"
          submitLabel="Comment"
          maxLength={LIMITS.commentTextMax}
          {posting}
          onsubmit={(d) => afterSend(oncomment(d), () => (draft = ''))}
        />
      {:else}
        <p class="muted small">Join {group.name} to comment.</p>
      {/if}
      {#if commentsStatus === 'loading'}
        {#each { length: 3 }, i (i)}<div class="row"><Skeleton circle width="32px" /><Skeleton height="56px" radius="var(--radius-md)" /></div>{/each}
      {:else if commentsStatus === 'error'}
        <InlineError message="Comments could not be loaded." {onretry} />
      {:else if tree.length === 0}
        <p class="muted">No comments yet.{canWrite ? ' Be the first.' : ''}</p>
      {:else}
        <CommentThread
          nodes={tree}
          {people}
          {flairsOf}
          viewerDid={viewer.user.did}
          {canModerate}
          canReply={canWrite}
          mentionResults={composer.mentionResults}
          onmentionquery={composer.onmentionquery}
          {now}
          onreply={(parentUri, d) => oncomment({ ...d, parentUri })}
          ondelete={ondeletecomment}
          onhide={onhidecomment}
          onreport={isMember ? onreportcomment : undefined}
        />
      {/if}
    </section>
  </div>
{/if}

<style>
  .comments {
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
</style>
