<!--
  One gallery entry in one state. A slim toolbar picks the state and theme; `?bare` hides it, for
  screenshots. Entries marked `shell` render inside the app shell, as they appear in the app.
-->
<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { CHATS, MENTIONABLE, MY_GROUPS, NOTIFICATIONS, NOW, SITE } from '../fixtures/index.ts';
  import { CHANNEL_PREVIEWS, VIEWER } from '../fixtures/views.ts';
  import { setMediaResolver } from '../media.ts';
  import { fixtureMediaResolver } from '../fixtures/index.ts';
  import { theme, type ThemeChoice } from '../theme/preference.svelte.ts';
  import AppShell from '../shell/AppShell.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import KitSheet from './KitSheet.svelte';
  import AppSpecimens from './AppSpecimens.svelte';
  import GroupSpecimens from './GroupSpecimens.svelte';
  import EventSpecimens from './EventSpecimens.svelte';
  import ChatSpecimens from './ChatSpecimens.svelte';
  import { entryById } from './entries.ts';
  import { provideLocation } from '../location.ts';

  // Sample media while the gallery is open; the app's own resolver comes back when it closes.
  const liveResolver = setMediaResolver(fixtureMediaResolver);
  onDestroy(() => setMediaResolver(liveResolver));

  // Location buttons do nothing real here: they wait a moment and then report what the state asks.
  const wait = () => new Promise((r) => setTimeout(r, 600));
  provideLocation({
    async share() {
      await wait();
      return state.includes('denied') ? 'denied' : 'shared';
    },
    async here() {
      await wait();
      return state.includes('denied') ? 'denied' : { latitude: 45.523, longitude: -122.627 };
    },
  });

  let { id }: { id: string } = $props();
  const entry = $derived(entryById(id));
  const state = $derived(page.url.searchParams.get('state') ?? entry?.states[0] ?? '');
  const bare = $derived(page.url.searchParams.has('bare'));
  const sidebarStatus = $derived(state === 'sidebar-loading' ? 'loading' : state === 'sidebar-error' ? 'error' : 'ready');
  const sidebarEmpty = $derived(state === 'sidebar-empty');
  /** "Find people" over the fixture people, after a short wait like a real search. */
  async function searchPeople(query: string) {
    await new Promise((r) => setTimeout(r, 300));
    const q = query.toLowerCase();
    return MENTIONABLE.filter((u) => `${u.displayName} ${u.handle}`.toLowerCase().includes(q));
  }
  const THEMES: ThemeChoice[] = ['system', 'light', 'dark'];
</script>

<svelte:head><title>{entry?.title ?? 'Not found'} · {state} · Gallery</title></svelte:head>

{#if !bare && entry}
  <nav class="toolbar" aria-label="Gallery">
    <a href="/dev/gallery">All screens</a>
    <span class="title">{entry.title}</span>
    <label>
      <span class="visually-hidden">State</span>
      <select value={state} onchange={(e) => (location.search = `?state=${e.currentTarget.value}`)}>
        {#each entry.states as s (s)}<option value={s}>{s}</option>{/each}
      </select>
    </label>
    <label>
      <span class="visually-hidden">Theme</span>
      <select value={theme.choice} onchange={(e) => theme.set(e.currentTarget.value as ThemeChoice)}>
        {#each THEMES as t (t)}<option value={t}>{t}</option>{/each}
      </select>
    </label>
  </nav>
{/if}

{#snippet specimen()}
  {#if !entry}
    <EmptyState icon="search" title="No such gallery entry" body="Go back to the list of screens." />
  {:else if entry.id === 'kit'}
    <main id="main" class="kit"><KitSheet sample={state} /></main>
  {:else if entry.id === 'shell'}
    <h1 class="page-title">Main column</h1>
    <p class="muted">Screens render here. The rail, tab bar and sidebar come from the shell.</p>
  {:else if entry.area === 'app'}
    <AppSpecimens id={entry.id} sample={state} />
  {:else if entry.area === 'groups' || entry.area === 'admin'}
    <GroupSpecimens id={entry.id} sample={state} />
  {:else if entry.area === 'events'}
    <EventSpecimens id={entry.id} sample={state} />
  {:else if entry.area === 'chats'}
    <ChatSpecimens id={entry.id} sample={state} />
  {/if}
{/snippet}

{#if entry?.shell}
  <AppShell
    site={SITE}
    me={VIEWER.user}
    groups={sidebarEmpty ? [] : MY_GROUPS}
    chats={sidebarEmpty ? [] : CHATS}
    channels={sidebarEmpty ? [] : CHANNEL_PREVIEWS}
    {sidebarStatus}
    unreadNotifications={NOTIFICATIONS.filter((n) => !n.readAt).length}
    currentPath={entry.shell}
    hideSidebar={entry.hideSidebar}
    now={NOW}
    {searchPeople}
  >
    {@render specimen()}
  </AppShell>
{:else}
  {@render specimen()}
{/if}

<style>
  .toolbar {
    position: sticky;
    /* Under the site's nav. */
    top: var(--site-nav);
    z-index: 50;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm) var(--space-md);
    align-items: center;
    padding: var(--space-xs) var(--space-md);
    background: var(--ink);
    color: var(--bg);
    font-size: var(--text-sm);
  }
  .toolbar a {
    color: inherit;
  }
  .title {
    font-weight: var(--weight-bold);
    margin-right: auto;
  }
  .toolbar select {
    font: inherit;
    min-height: 32px;
    border-radius: var(--radius-sm);
    border: none;
    padding: 0 var(--space-sm);
  }
  .kit {
    max-width: 960px;
    margin: 0 auto;
    padding: var(--space-xl) var(--space-lg);
  }
</style>
