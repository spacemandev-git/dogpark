<!--
  Someone's profile in the community: who they are, the public groups they are in, the upcoming
  events they are going to, and their newest posts in those groups, with a link to their page in
  their profile page on the site when it has one (`memberPage`). Events come only from groups the viewer
  shares with them (a group's events are for its members), so the empty state says which it is.
-->
<script lang="ts">
  import type { PublicProfile, ViewerGroupStatus } from '@dogpark/shared';
  import { accountUrl } from '../community.svelte.ts';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Icon from '../icons/Icon.svelte';
  import EventCard from '../components/EventCard.svelte';
  import GroupCard from '../components/GroupCard.svelte';
  import RichText from '../components/RichText.svelte';
  import { eventSummaryRow, summaryRow } from '../data/adapt.ts';
  import { fullDateTime, plural, relativeTime } from '../format.ts';
  import { HOME_PATH, eventPath, groupPath, postPath } from '../paths.ts';

  interface Props {
    /** The handle or DID the page was opened with, for the not-found message. */
    handle: string;
    profile: PublicProfile | null;
    status: 'loading' | 'ready' | 'notFound' | 'error';
    error?: string | null;
    isMe?: boolean;
    statusOf: (groupDid: string) => ViewerGroupStatus;
    /** Shown when a direct chat with this person can be started: they have an encrypted-chat key. */
    canMessage?: boolean;
    messaging?: boolean;
    onmessage?: () => void;
    now?: number;
    onretry?: () => void;
  }

  let { handle, profile, status, error = null, isMe = false, statusOf, canMessage = false, messaging = false, onmessage, now, onretry }: Props = $props();

  const groupsByDid = $derived(new Map((profile?.groups ?? []).map((g) => [g.did, g])));
  const name = $derived(profile ? profile.user.displayName || profile.user.handle : '');
  const firstName = $derived(name.split(/\s+/)[0] || name);
  const sharesGroup = $derived(isMe || (profile?.groups ?? []).some((g) => statusOf(g.did) === 'member'));
</script>

{#if status === 'loading'}
  <div class="stack profile-page" aria-busy="true" aria-label="Loading profile">
    <div class="card head">
      <Skeleton circle width="96px" />
      <div class="stack titles"><Skeleton width="50%" height="28px" /><Skeleton width="35%" /><Skeleton lines={2} /></div>
    </div>
    {#each { length: 2 }, i (i)}<div class="card"><Skeleton width="30%" height="20px" /><Skeleton lines={3} /></div>{/each}
  </div>
{:else if status === 'notFound'}
  <EmptyState icon="search" title="No one in the community by that name" body="No one in the community goes by @{handle.replace(/^@/, '')}. Check the spelling, or use Find people to search by name. A member who has never opened the community has no profile here yet.">
    {#snippet action()}<Button href={HOME_PATH} icon="home">Go home</Button>{/snippet}
  </EmptyState>
{:else if status === 'error' || !profile}
  <InlineError message={error ?? "This profile couldn't be loaded."} {onretry} />
{:else}
  {@const user = profile.user}
  <div class="stack profile-page">
    <section class="card head" aria-labelledby="profile-name">
      <Avatar name={name} seed={user.did} src={user.avatarUrl} size={96} />
      <div class="titles">
        <h1 id="profile-name" class="name">{name}</h1>
        <p class="handle">@{user.handle}</p>
        {#if user.bio}<p class="bio">{user.bio}</p>{:else if isMe}<p class="bio muted">You haven't written a bio yet.</p>{/if}
        {#if isMe || canMessage || profile.memberPage}
          <div class="actions">
            {#if isMe}
              <Button href={accountUrl()} icon="edit">Edit profile</Button>
            {:else if canMessage}
              <Button variant="primary" icon="chat" loading={messaging} onclick={onmessage}>Message</Button>
            {/if}
            {#if profile.memberPage}
              <Button href={profile.memberPage} icon="globe">Profile page</Button>
            {/if}
          </div>
        {/if}
      </div>
    </section>

    <section class="section" aria-labelledby="profile-groups">
      <h2 id="profile-groups" class="section-title">Groups</h2>
      {#if profile.groups.length === 0}
        <EmptyState compact icon="groups" title={isMe ? "You aren't in any public groups" : `${firstName} isn't in any public groups`} body={isMe ? 'Private groups and unlisted ones never show on your profile.' : undefined} />
      {:else}
        <ul class="grid" role="list">
          {#each profile.groups as group (group.did)}
            <li><GroupCard group={summaryRow(group)} href={groupPath(group.handle)} status={statusOf(group.did)} /></li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="section" aria-labelledby="profile-events">
      <h2 id="profile-events" class="section-title">Going to</h2>
      {#if profile.events.length === 0}
        {#if !sharesGroup}
          <EmptyState compact icon="calendar" title="Events are for group members" body="A group's events are only shown to its members. Join a group {firstName} is in to see which of its events they're going to." />
        {:else}
          <EmptyState compact icon="calendar" title={isMe ? "You aren't going to anything coming up" : `${firstName} isn't going to anything coming up`} body={isMe ? 'Events you say you are going to in your public groups show here.' : 'This only covers events in groups you are both in.'} />
        {/if}
      {:else}
        <ul class="stack" role="list" style:--gap="var(--space-sm)">
          {#each profile.events as event (event.uri)}
            {@const group = groupsByDid.get(event.groupDid)}
            <li><EventCard event={eventSummaryRow(event)} href={group ? eventPath(group.handle, event.uri) : '/events'} groupName={group?.name ?? event.groupName} /></li>
          {/each}
        </ul>
        {#if !isMe}<p class="muted small">Only events in groups you are both in are shown.</p>{/if}
      {/if}
    </section>

    <section class="section" aria-labelledby="profile-posts">
      <h2 id="profile-posts" class="section-title">Recent posts</h2>
      {#if profile.posts.length === 0}
        <EmptyState compact icon="edit" title={isMe ? "You haven't posted in a public group yet" : `${firstName} hasn't posted in a public group yet`} />
      {:else}
        <ul class="posts" role="list">
          {#each profile.posts as post (post.uri)}
            {@const group = groupsByDid.get(post.groupDid)}
            {@const href = group ? postPath(group.handle, post.uri) : HOME_PATH}
            <li>
              <article class="post">
                <p class="meta">
                  {#if group}<a class="group-link" href={groupPath(group.handle)}>{group.name}</a><span aria-hidden="true">·</span>{/if}
                  <a class="time" {href} title={fullDateTime(post.createdAt)}><time datetime={new Date(post.createdAt).toISOString()}>{relativeTime(post.createdAt, now)}</time></a>
                  {#if post.editedAt}<span aria-hidden="true">·</span><span title="Edited {fullDateTime(post.editedAt)}">edited</span>{/if}
                </p>
                {#if post.text}<RichText text={post.text} facets={post.facets} clamp={4} />{/if}
                <p class="foot">
                  <a class="open" {href}><Icon name="chat" size={16} />{post.commentCount ? plural(post.commentCount, 'comment') : 'No comments yet'}</a>
                  {#if post.mediaCount}<span class="attachments"><Icon name="paperclip" size={16} />{plural(post.mediaCount, 'attachment')}</span>{/if}
                </p>
              </article>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
{/if}

<style>
  .profile-page {
    gap: var(--space-xl);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .head {
    flex-direction: row;
    align-items: flex-start;
    gap: var(--space-lg);
  }
  .titles {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }
  .name {
    font-size: var(--text-xxl);
    overflow-wrap: anywhere;
  }
  .handle {
    color: var(--ink-soft);
    overflow-wrap: anywhere;
  }
  .bio {
    margin-top: var(--space-xs);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    margin-top: var(--space-sm);
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
    gap: var(--space-md);
    margin: 0;
  }
  .grid > li {
    display: flex;
    flex-direction: column;
  }
  .grid > li > :global(*) {
    flex: 1;
  }
  .posts {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin: 0;
  }
  .post {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    min-width: 0;
  }
  .meta,
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .meta a,
  .foot a {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    color: var(--ink-soft);
    text-decoration: none;
  }
  .meta a:hover,
  .foot a:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  .meta .group-link {
    color: var(--ink);
    font-weight: var(--weight-semibold);
  }
  .foot {
    gap: var(--space-md);
  }
  .foot .open {
    font-weight: var(--weight-bold);
  }
  .attachments {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  @media (max-width: 480px) {
    .head {
      flex-direction: column;
      align-items: center;
      text-align: center;
    }
    .actions {
      justify-content: center;
    }
  }
</style>
