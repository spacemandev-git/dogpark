<!--
  Home: new posts from every group the person is in (each labelled with its group), a strip of
  upcoming events from those groups, and a composer that posts to a chosen group. The chats and
  channels sidebar comes from the app shell.
-->
<script lang="ts">
  import { hasPower, type RsvpStatus } from '@dogpark/shared';
  import type { EventRow, GroupRow, RoleRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import LoadMore from '../ui/LoadMore.svelte';
  import Select from '../ui/Select.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Composer from '../components/Composer.svelte';
  import EventCard from '../components/EventCard.svelte';
  import PostCard from '../components/PostCard.svelte';
  import { eventPath, groupPath, postPath } from '../paths.ts';
  import { postingFor } from '../rows.ts';
  import type { PostActions } from '../actions.ts';
  import { afterSend } from '../send.ts';
  import type { ComposerKit, ComposerSubmit, GroupView, LoadStatus, People, PostItem, SendResult, Viewer } from '../types.ts';

  interface Props {
    viewer: Viewer;
    people: People;
    feed: readonly { post: PostItem; group: GroupRow }[];
    feedStatus: LoadStatus;
    hasMore?: boolean;
    loadingMore?: boolean;
    /** The viewer's groups, with their powers in each. */
    groups: ReadonlyMap<string, GroupView>;
    flairsOf: (groupDid: string, did: string) => RoleRow[];
    events: readonly { event: EventRow; group: GroupRow; rsvp: RsvpStatus | null }[];
    eventsStatus: LoadStatus;
    /** One kit for every group, or a kit per group (uploads belong to the group they are posted in). */
    composer: ComposerKit | ((groupDid: string) => ComposerKit);
    actions: PostActions;
    now?: number;
    onpost: (groupDid: string, draft: ComposerSubmit) => SendResult;
    onloadmore: () => void;
    onretry: () => void;
  }

  let { viewer, people, feed, feedStatus, hasMore = false, loadingMore = false, groups, flairsOf, events, eventsStatus, composer, actions, now, onpost, onloadmore, onretry }: Props = $props();

  let composing = $state(false);
  let draft = $state('');
  let poll = $state<string[] | null>(null);
  let groupDid = $state('');
  const groupOptions = $derived([...groups.values()].map((v) => ({ value: v.group.did, label: v.group.name })));
  $effect(() => {
    if (!groupDid && groupOptions[0]) groupDid = groupOptions[0].value;
  });
  const target = $derived(groups.get(groupDid));
  const posting = $derived(target ? postingFor(target, viewer) : null);
  const kit = $derived(typeof composer === 'function' ? composer(groupDid) : composer);
  const firstName = $derived(viewer.user.displayName.split(' ')[0]);
</script>

<div class="home stack">
  <h1 class="visually-hidden">Home</h1>

  {#if groups.size > 0}
    {#if composing}
      <section class="compose stack" aria-label="New post" style:--gap="var(--space-sm)">
        <Select label="Post in" options={groupOptions} bind:value={groupDid} />
        <Composer
          {...kit}
          bind:value={draft}
          label="Write a post"
          placeholder="Share news, ask a question, or post photos…"
          {posting}
          autofocus
          allowPoll
          bind:poll
          onsubmit={(d) =>
            afterSend(onpost(groupDid, d), () => {
              draft = '';
              poll = null;
              composing = false;
            })}
        />
        <div><Button variant="ghost" size="sm" onclick={() => (composing = false)}>Cancel</Button></div>
      </section>
    {:else}
      <button type="button" class="composer-entry" onclick={() => (composing = true)}>
        <Avatar name={viewer.user.displayName} seed={viewer.user.did} src={viewer.user.avatarUrl} size={40} />
        <span>What's new, {firstName}?</span>
      </button>
    {/if}
  {/if}

  <section aria-labelledby="home-events" class="events">
    <div class="section-head">
      <h2 id="home-events" class="section-title">Coming up</h2>
      <a href="/events" class="see-all">All events</a>
    </div>
    {#if eventsStatus === 'loading'}
      <div class="strip" aria-busy="true">
        {#each { length: 3 }, i (i)}<div class="sk-tile"><Skeleton height="96px" radius="var(--radius-lg)" /><Skeleton lines={2} /></div>{/each}
      </div>
    {:else if eventsStatus === 'error'}
      <InlineError message="Upcoming events could not be loaded." onretry={onretry} />
    {:else if events.length === 0}
      <p class="muted small">No upcoming events in your groups yet.</p>
    {:else}
      <ul class="strip" role="list">
        {#each events as e (e.event.uri)}
          <li><EventCard variant="tile" event={e.event} groupName={e.group.name} rsvp={e.rsvp} href={eventPath(e.group.handle, e.event.uri)} /></li>
        {/each}
      </ul>
    {/if}
  </section>

  <section aria-labelledby="home-feed" class="stack">
    <h2 id="home-feed" class="section-title">From your groups</h2>
    {#if feedStatus === 'loading'}
      <div class="stack" aria-busy="true" aria-label="Loading posts">
        {#each { length: 3 }, i (i)}
          <div class="sk-post"><div class="row"><Skeleton circle width="44px" /><Skeleton width="40%" /></div><Skeleton lines={3} /></div>
        {/each}
      </div>
    {:else if feedStatus === 'error'}
      <InlineError message="Your feed could not be loaded. Check your connection." {onretry} />
    {:else if groups.size === 0}
      <EmptyState icon="groups" title="Join a group to fill your feed" body="Posts from every group you're in show up here, newest first.">
        {#snippet action()}<div class="row"><Button variant="primary" href="/groups" icon="search">Find groups</Button><Button href="/groups/new" icon="plus">Create a group</Button></div>{/snippet}
      </EmptyState>
    {:else if feed.length === 0}
      <EmptyState icon="sparkle" title="Nothing new yet" body="When people post in your groups, it will show up here." />
    {:else}
      <ul class="stack feed" role="list">
        {#each feed as item (item.post.uri)}
          {@const view = groups.get(item.group.did)}
          <li>
            <PostCard
              post={item.post}
              author={people.get(item.post.authorDid)}
              flairs={flairsOf(item.group.did, item.post.authorDid)}
              group={item.group}
              groupHref={groupPath(item.group.handle)}
              href={postPath(item.group.handle, item.post.uri)}
              {people}
              {now}
              isAuthor={item.post.authorDid === viewer.user.did}
              canModerate={hasPower(view?.powers, 'moderate')}
              onedit={(text) => actions.onedit(item.post.uri, text)}
              ondelete={() => actions.ondelete(item.post.uri)}
              onhide={(hidden) => actions.onhide(item.post.uri, hidden)}
              onreport={(r) => actions.onreport(item.group.did, item.post.uri, r)}
              onvote={(option) => actions.onvote(item.post.uri, option)}
            />
          </li>
        {/each}
      </ul>
      <LoadMore {hasMore} loading={loadingMore} label="Show older posts" onclick={onloadmore} />
    {/if}
  </section>
</div>

<style>
  .composer-entry {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    width: 100%;
    min-height: 64px;
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink-soft);
    font-size: var(--text-md);
    text-align: left;
    cursor: text;
  }
  .composer-entry:hover {
    border-color: var(--control-line);
  }
  .compose {
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
  }
  .section-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: var(--space-sm);
  }
  .see-all {
    font-weight: var(--weight-bold);
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .strip {
    display: flex;
    gap: var(--space-md);
    overflow-x: auto;
    margin: 0 calc(-1 * var(--space-lg));
    padding: 4px var(--space-lg);
    scroll-padding-inline: var(--space-lg);
    scroll-snap-type: x mandatory;
    scrollbar-width: thin;
  }
  .strip > li {
    scroll-snap-align: start;
    display: flex;
  }
  .sk-tile {
    flex: none;
    width: 280px;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .sk-post {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .feed {
    --gap: var(--space-md);
  }
</style>
