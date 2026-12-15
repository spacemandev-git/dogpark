<!--
  A community's front page for visitors who are not signed in: its name, icon and description, how
  to sign in or make an account, and what anyone may see of it (its public groups, the newest posts
  on its public board). Signed-in members go to /home instead.
-->
<script lang="ts">
  import { currentCommunity, titled } from '#lib/social/community.svelte.ts';
  import { plural, timeAgo } from '#lib/social/format.ts';
  import { HOME_PATH, loginPath } from '#lib/social/paths.ts';
  import { iconUrl } from '#lib/social/site.ts';
  import Button from '#lib/social/ui/Button.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const community = $derived(currentCommunity());
  const front = $derived(data.front);
  const now = Date.now();
  const joinWords: Record<string, string> = {
    open: 'Anyone with an account can join.',
    approval: 'Anyone can ask to join; the people who run it say yes.',
    invite: 'Members join by invitation.'
  };
</script>

<svelte:head>
  <title>{titled('')}</title>
  {#if community?.description}<meta name="description" content={community.description} />{/if}
</svelte:head>

{#if community}
  <main id="main" class="welcome">
    <header class="hero">
      <img class="icon" src={iconUrl(community.iconTag, 512)} alt="" width="96" height="96" />
      <h1>{community.name}</h1>
      {#if community.description}<p class="lead">{community.description}</p>{/if}
      {#if front.home}
        <p class="facts">{plural(front.home.memberCount, 'member')}. {joinWords[front.home.joinPolicy] ?? ''}</p>
      {/if}
      <div class="actions">
        <Button variant="primary" href={loginPath(HOME_PATH)}>Sign in</Button>
        <Button href={`/signup?returnTo=${encodeURIComponent(HOME_PATH)}`}>Create an account</Button>
      </div>
      <p class="small muted">You can also sign in with the account you use on Bluesky.</p>
    </header>

    {#if front.groups.length}
      <section aria-labelledby="w-groups" class="section">
        <h2 id="w-groups">Groups in {community.name}</h2>
        <ul role="list" class="groups">
          {#each front.groups as group (group.handle)}
            <li class="group">
              <p class="group-name">{group.name}</p>
              {#if group.description}<p class="small muted clamp">{group.description}</p>{/if}
              <p class="small muted">{plural(group.memberCount, 'member')}</p>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if front.posts.length}
      <section aria-labelledby="w-posts" class="section">
        <h2 id="w-posts">Lately on {front.home?.name ?? community.name}</h2>
        <ul role="list" class="posts">
          {#each front.posts as post, i (i)}
            <li class="post">
              <p class="small muted"><strong class="author">{post.authorName || 'A member'}</strong> · {timeAgo(post.createdAt, now)}</p>
              <p class="post-text">{post.text}</p>
            </li>
          {/each}
        </ul>
        <p class="small muted">Sign in to read more, comment and see events.</p>
      </section>
    {/if}
  </main>
{/if}

<style>
  .welcome {
    max-width: 760px;
    margin: 0 auto;
    padding: var(--space-xxl) var(--space-lg) var(--space-xxxl);
    display: flex;
    flex-direction: column;
    gap: var(--space-xxl);
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--space-md);
    padding: var(--space-xxl) var(--space-lg);
    border-radius: var(--radius-xl);
    background: var(--primary);
    color: var(--primary-ink);
  }
  .icon {
    width: 96px;
    height: 96px;
    border-radius: 24px;
  }
  h1 {
    font-size: var(--text-display);
    color: var(--primary-ink);
  }
  .lead {
    font-size: var(--text-lg);
    max-width: 52ch;
  }
  .facts {
    font-weight: var(--weight-semibold);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--space-sm);
    margin-top: var(--space-sm);
  }
  .hero .small {
    color: var(--primary-ink);
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  h2 {
    font-size: var(--text-xl);
  }
  .groups {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: var(--space-md);
    margin: 0;
  }
  .group,
  .post {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-lg);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  .group-name {
    font-weight: var(--weight-bold);
  }
  .clamp {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .posts {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin: 0;
  }
  .author {
    color: var(--ink);
  }
  .post-text {
    white-space: pre-wrap;
  }
</style>
