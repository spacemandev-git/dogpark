<!-- A group's posts, newest first, with the composer for members (or why they cannot post: the group's area). -->
<script lang="ts">
  import { hasPower } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import LoadMore from '../../ui/LoadMore.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Composer from '../../components/Composer.svelte';
  import PostCard from '../../components/PostCard.svelte';
  import { postPath } from '../../paths.ts';
  import { postingFor } from '../../rows.ts';
  import type { PostActions } from '../../actions.ts';
  import { afterSend } from '../../send.ts';
  import type { ComposerKit, ComposerSubmit, GroupView, LoadStatus, People, PostItem, SendResult, Viewer } from '../../types.ts';

  interface Props {
    view: GroupView;
    viewer: Viewer;
    people: People;
    posts: readonly PostItem[];
    status: LoadStatus;
    hasMore?: boolean;
    loadingMore?: boolean;
    flairsOf: (did: string) => RoleRow[];
    composer: ComposerKit;
    actions: PostActions;
    now?: number;
    onpost: (draft: ComposerSubmit) => SendResult;
    onloadmore: () => void;
    onretry: () => void;
  }

  let { view, viewer, people, posts, status, hasMore = false, loadingMore = false, flairsOf, composer, actions, now, onpost, onloadmore, onretry }: Props = $props();
  let draft = $state('');
  let poll = $state<string[] | null>(null);
  const isMember = $derived(view.status === 'member');
  const posting = $derived(postingFor(view, viewer));
  const canModerate = $derived(hasPower(view.powers, 'moderate'));
  const sorted = $derived([...posts].sort((a, b) => b.seq - a.seq));
</script>

<div class="stack">
  {#if isMember}
    <Composer
      {...composer}
      bind:value={draft}
      label="Write a post in {view.group.name}"
      placeholder="Write something to the group…"
      {posting}
      allowPoll
      bind:poll
      onsubmit={(d) =>
        afterSend(onpost(d), () => {
          draft = '';
          poll = null;
        })}
    />
  {/if}

  {#if status === 'loading'}
    <div class="stack" aria-busy="true" aria-label="Loading posts">
      {#each { length: 3 }, i (i)}<div class="sk"><div class="row"><Skeleton circle width="44px" /><Skeleton width="35%" /></div><Skeleton lines={3} /></div>{/each}
    </div>
  {:else if status === 'error'}
    <InlineError message="Posts could not be loaded." {onretry} />
  {:else if sorted.length === 0}
    <EmptyState icon="sparkle" title="No posts yet" body={isMember ? 'Start the conversation: introduce yourself or share something.' : 'When members post, it shows up here.'} />
  {:else}
    <ul class="stack list" role="list">
      {#each sorted as post (post.uri)}
        <li>
          <PostCard
            {post}
            author={people.get(post.authorDid)}
            flairs={flairsOf(post.authorDid)}
            href={postPath(view.group.handle, post.uri)}
            {people}
            {now}
            isAuthor={post.authorDid === viewer.user.did}
            {canModerate}
            onedit={(text) => actions.onedit(post.uri, text)}
            ondelete={() => actions.ondelete(post.uri)}
            onhide={(hidden) => actions.onhide(post.uri, hidden)}
            onreport={isMember ? (r) => actions.onreport(view.group.did, post.uri, r) : undefined}
            onvote={isMember ? (option) => actions.onvote(post.uri, option) : undefined}
          />
        </li>
      {/each}
    </ul>
    <LoadMore {hasMore} loading={loadingMore} label="Show older posts" onclick={onloadmore} />
  {/if}
</div>

<style>
  .list {
    --gap: var(--space-md);
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
</style>
