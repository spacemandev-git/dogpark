<!--
  The signed-in layout. Wide screens: a navigation rail on the left (compact under 1200px), the main
  column, and the chats and channels sidebar on the right (from 1200px). Narrow screens: a top bar
  and a bottom tab bar, where the sidebar becomes the Chats tab. "Find people" is in the rail and the top bar, so it is
  one click away on every page at every width.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { UserSummary } from '@dogpark/shared';
  import type { GroupRow, UserRow } from '@dogpark/stdb';
  import Avatar from '../ui/Avatar.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import Logo from '../components/Logo.svelte';
  import ChatsChannelsPanel from '../components/ChatsChannelsPanel.svelte';
  import { groupPath, profilePath } from '../paths.ts';
  import PeopleSearch from './PeopleSearch.svelte';
  import type { ChannelPreview, ChatPreview, LoadStatus } from '../types.ts';

  interface Props {
    me: UserRow;
    groups: readonly GroupRow[];
    chats: readonly ChatPreview[];
    channels: readonly ChannelPreview[];
    sidebarStatus?: LoadStatus;
    unreadNotifications?: number;
    currentPath: string;
    /** Hide the right sidebar, for screens that are themselves a chat or the chats list. */
    hideSidebar?: boolean;
    now?: number;
    /** People whose name or handle matches, for "Find people". */
    searchPeople: (query: string) => Promise<UserSummary[]>;
    children: Snippet;
  }

  let { me, groups, chats, channels, sidebarStatus = 'ready', unreadNotifications = 0, currentPath, hideSidebar = false, now, searchPeople, children }: Props = $props();
  let findingPeople = $state(false);
  // Conversations with something unread. `/chats` lists chats only; the narrow Inbox lists channels too.
  const unreadChats = $derived(chats.reduce((n, c) => n + (c.unread > 0 ? 1 : 0), 0));
  const unreadInbox = $derived(unreadChats + channels.reduce((n, c) => n + (c.unread > 0 ? 1 : 0), 0));

  const NAV: { href: string; label: string; icon: IconName }[] = [
    { href: '/', label: 'Home', icon: 'home' },
    { href: '/groups', label: 'Groups', icon: 'groups' },
    { href: '/events', label: 'Events', icon: 'calendar' },
    { href: '/chats', label: 'Chats', icon: 'chat' },
    { href: '/notifications', label: 'Notifications', icon: 'bell' },
    { href: '/settings', label: 'Settings', icon: 'settings' },
  ];
  const TABS: { href: string; label: string; icon: IconName }[] = [
    { href: '/', label: 'Home', icon: 'home' },
    { href: '/groups', label: 'Groups', icon: 'groups' },
    { href: '/events', label: 'Events', icon: 'calendar' },
    { href: '/inbox', label: 'Chats', icon: 'chat' },
    { href: '/notifications', label: 'Alerts', icon: 'bell' },
  ];

  function isActive(href: string): boolean {
    if (href === '/') return currentPath === '/';
    if (href === '/chats' || href === '/inbox') return currentPath.startsWith('/chats') || currentPath.startsWith('/inbox');
    if (href === '/groups') return currentPath.startsWith('/groups') || currentPath.startsWith('/g/');
    return currentPath.startsWith(href);
  }

  function badgeFor(href: string): number {
    if (href === '/notifications') return unreadNotifications;
    if (href === '/chats') return unreadChats;
    if (href === '/inbox') return unreadInbox;
    return 0;
  }
</script>

<a class="skip-link" href="#main">Skip to content</a>

<div class={['shell', { 'no-sidebar': hideSidebar }]}>
  <header class="topbar">
    <a href="/" class="home-link" aria-label="Dog Park home"><Logo size={32} /></a>
    <div class="topbar-actions">
      <IconButton icon="search" label="Find people" aria-haspopup="dialog" onclick={() => (findingPeople = true)} />
      <a href="/settings" class="me-link" aria-label="Settings and profile"><Avatar name={me.displayName} seed={me.did} src={me.avatarUrl} size={36} /></a>
    </div>
  </header>

  <nav class="rail" aria-label="Main">
    <a href="/" class="rail-logo" aria-label="Dog Park home"><Logo size={36} /></a>
    <ul role="list" class="rail-list">
      {#each NAV as item (item.href)}
        {@const badge = badgeFor(item.href)}
        <li>
          <a href={item.href} class="rail-item" aria-current={isActive(item.href) ? 'page' : undefined}>
            <span class="rail-icon"><Icon name={item.icon} size={22} />{#if badge}<span class="dot" aria-hidden="true">{badge > 9 ? '9+' : badge}</span>{/if}</span>
            <span class="rail-label">{item.label}{#if badge}<span class="visually-hidden">, {badge} unread</span>{/if}</span>
          </a>
        </li>
      {/each}
    </ul>
    <button type="button" class="rail-item find" aria-haspopup="dialog" aria-label="Find people" title="Find people" onclick={() => (findingPeople = true)}>
      <span class="rail-icon"><Icon name="search" size={22} /></span>
      <span class="rail-label" aria-hidden="true">Find people</span>
    </button>
    {#if groups.length}
      <p class="rail-heading" id="rail-groups">Your groups</p>
      <ul role="list" class="rail-list groups" aria-labelledby="rail-groups">
        {#each groups as group (group.did)}
          {@const href = groupPath(group.handle)}
          <li>
            <a {href} class="rail-item group" aria-current={currentPath.startsWith(href) ? 'page' : undefined} title={group.name}>
              <Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={32} shape="rounded" />
              <span class="rail-label">{group.name}</span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
    <a href="/groups/new" class="rail-item create">
      <span class="rail-icon"><Icon name="plus" size={22} /></span>
      <span class="rail-label">Create a group</span>
    </a>
    <a href={profilePath(me.handle)} class="rail-item me" aria-current={currentPath === profilePath(me.handle) ? 'page' : undefined} aria-label="Your profile, {me.displayName}">
      <Avatar name={me.displayName} seed={me.did} src={me.avatarUrl} size={32} />
      <span class="rail-label" aria-hidden="true"><span class="me-name">{me.displayName}</span><span class="me-handle">@{me.handle}</span></span>
    </a>
  </nav>

  <main id="main" class="main" tabindex="-1">
    {@render children()}
  </main>

  {#if !hideSidebar}
    <aside class="sidebar" aria-label="Chats and channels">
      <ChatsChannelsPanel {chats} {channels} status={sidebarStatus} {currentPath} {now} />
    </aside>
  {/if}

  <nav class="tabbar" aria-label="Main">
    {#each TABS as tab (tab.href)}
      {@const badge = badgeFor(tab.href)}
      <a href={tab.href} class="tab" aria-current={isActive(tab.href) ? 'page' : undefined}>
        <span class="tab-icon"><Icon name={tab.icon} size={24} />{#if badge}<span class="dot" aria-hidden="true">{badge > 9 ? '9+' : badge}</span>{/if}</span>
        <span class="tab-label">{tab.label}{#if badge}<span class="visually-hidden">, {badge} unread</span>{/if}</span>
      </a>
    {/each}
  </nav>
</div>

<PeopleSearch bind:open={findingPeople} search={searchPeople} />

<style>
  .shell {
    --rail: 0px;
    --side: 0px;
    min-height: 100dvh;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'top' 'main';
    grid-template-rows: auto 1fr;
  }
  .topbar {
    grid-area: top;
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-xs) var(--space-md);
    padding-top: max(var(--space-xs), env(safe-area-inset-top));
    background: var(--bg);
    border-bottom: 1px solid var(--line);
  }
  .home-link {
    display: inline-flex;
    min-height: 44px;
    align-items: center;
    text-decoration: none;
  }
  .topbar-actions {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .me-link {
    text-decoration: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
  }
  .main {
    grid-area: main;
    min-width: 0;
    width: 100%;
    max-width: 720px;
    margin: 0 auto;
    padding: var(--space-lg) var(--space-lg) calc(96px + env(safe-area-inset-bottom));
  }
  .main:focus {
    outline: none;
  }
  .rail,
  .sidebar {
    display: none;
  }
  .tabbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 20;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    padding: var(--space-xs) var(--space-xs) max(var(--space-xs), env(safe-area-inset-bottom));
    background: var(--surface);
    border-top: 1px solid var(--line);
  }
  .tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-height: 56px;
    border-radius: var(--radius-md);
    color: var(--ink-soft);
    text-decoration: none;
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
  }
  .tab-icon {
    position: relative;
    display: grid;
    place-items: center;
    width: 56px;
    height: 30px;
    border-radius: var(--radius-pill);
  }
  .tab[aria-current='page'] {
    color: var(--ink);
  }
  .tab[aria-current='page'] .tab-icon {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .dot {
    position: absolute;
    top: -4px;
    right: 6px;
    min-width: 18px;
    height: 18px;
    padding: 0 4px;
    border-radius: var(--radius-pill);
    background: var(--danger);
    color: var(--surface);
    font-size: 11px;
    line-height: 18px;
    text-align: center;
    font-weight: var(--weight-bold);
  }

  @media (min-width: 900px) {
    .shell {
      --rail: 88px;
      grid-template-columns: var(--rail) minmax(0, 1fr);
      grid-template-areas: 'rail main';
      grid-template-rows: 1fr;
    }
    .topbar,
    .tabbar {
      display: none;
    }
    .main {
      padding: var(--space-xl) var(--space-xl) var(--space-xxxl);
    }
    .rail {
      grid-area: rail;
      position: sticky;
      top: 0;
      height: 100dvh;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: var(--space-xs);
      padding: var(--space-lg) var(--space-md);
      border-right: 1px solid var(--line);
      scrollbar-width: thin;
    }
    .rail-logo {
      display: flex;
      justify-content: center;
      padding: var(--space-xs) 0 var(--space-lg);
      text-decoration: none;
    }
    .rail-logo :global(.word) {
      display: none;
    }
    .rail-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin: 0;
    }
    .rail-item {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: var(--space-md);
      min-height: 48px;
      padding: var(--space-xs);
      border-radius: var(--radius-md);
      color: var(--ink-soft);
      text-decoration: none;
      font-weight: var(--weight-bold);
    }
    button.rail-item {
      width: 100%;
      border: 0;
      background: none;
      font: inherit;
      cursor: pointer;
    }
    .rail-item:hover {
      background: var(--surface-alt);
      color: var(--ink);
    }
    .rail-item[aria-current='page'] {
      background: var(--primary);
      color: var(--primary-ink);
    }
    .rail-icon {
      position: relative;
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
    }
    .rail-icon .dot {
      right: -8px;
    }
    .rail-label {
      display: none;
    }
    .rail-heading {
      display: none;
    }
    .groups {
      border-top: 1px solid var(--line);
      padding-top: var(--space-sm);
      margin-top: var(--space-sm);
    }
    .create {
      color: var(--primary-strong);
    }
    .me {
      margin-top: auto;
    }
  }

  @media (min-width: 1200px) {
    .shell {
      --rail: 264px;
      --side: 320px;
      grid-template-columns: var(--rail) minmax(0, 1fr) var(--side);
      grid-template-areas: 'rail main side';
    }
    .shell.no-sidebar {
      grid-template-columns: var(--rail) minmax(0, 1fr);
      grid-template-areas: 'rail main';
    }
    .rail-logo {
      justify-content: flex-start;
      padding-left: var(--space-sm);
    }
    .rail-logo :global(.word) {
      display: inline;
    }
    .rail-item {
      justify-content: flex-start;
      padding: var(--space-xs) var(--space-md);
    }
    .rail-item.group,
    .rail-item.me {
      padding-left: var(--space-sm);
    }
    .rail-label {
      display: flex;
      flex-direction: column;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rail-label .me-name,
    .rail-label .me-handle {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .me-handle {
      font-size: var(--text-xs);
      font-weight: var(--weight-semibold);
    }
    .rail-heading {
      display: block;
      margin: var(--space-md) 0 0;
      padding: var(--space-sm) var(--space-md) 0;
      border-top: 1px solid var(--line);
      font-size: var(--text-xs);
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--ink-soft);
    }
    .groups {
      border-top: 0;
      margin-top: 0;
      padding-top: 0;
    }
    .sidebar {
      grid-area: side;
      display: block;
      position: sticky;
      top: 0;
      height: 100dvh;
      overflow-y: auto;
      padding: var(--space-xl) var(--space-lg);
      border-left: 1px solid var(--line);
      scrollbar-width: thin;
    }
  }

  @media (min-width: 1600px) {
    .main {
      max-width: 760px;
    }
  }
</style>
