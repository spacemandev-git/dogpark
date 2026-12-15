<!--
  The community app's frame. One header across the top, the app's own: the community's icon and
  name, and "Find people"; on narrow screens Settings and the person's profile too, since the rail
  that has them is hidden there. Wide screens: a navigation rail on the left (compact under
  1200px), the main column, and the chats and channels sidebar on the right (from 1200px). Narrow
  screens: a bottom tab bar, where the sidebar becomes the Chats tab.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { UserSummary } from '@dogpark/shared';
  import type { GroupRow, UserRow } from '@dogpark/index';
  import type { CommunitySiteView } from '../site.ts';
  import CommunityMark from './CommunityMark.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import ChatsChannelsPanel from '../components/ChatsChannelsPanel.svelte';
  import { HOME_PATH, groupPath, profilePath } from '../paths.ts';
  import PeopleSearch from './PeopleSearch.svelte';
  import type { ChannelPreview, ChatPreview, LoadStatus } from '../types.ts';

  interface Props {
    /** The community whose app this is. */
    site: CommunitySiteView;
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
    /** Whether the person runs the community, for the link to running it. */
    runsCommunity?: boolean;
    children: Snippet;
  }

  let { site, runsCommunity = false, me, groups, chats, channels, sidebarStatus = 'ready', unreadNotifications = 0, currentPath, hideSidebar = false, now, searchPeople, children }: Props = $props();
  let findingPeople = $state(false);
  // Conversations with something unread. `/chats` lists chats only; the narrow Inbox lists channels too.
  const unreadChats = $derived(chats.reduce((n, c) => n + (c.unread > 0 ? 1 : 0), 0));
  const unreadInbox = $derived(unreadChats + channels.reduce((n, c) => n + (c.unread > 0 ? 1 : 0), 0));

  const NAV: { href: string; label: string; icon: IconName }[] = [
    { href: HOME_PATH, label: 'Home', icon: 'home' },
    { href: '/groups', label: 'Groups', icon: 'groups' },
    { href: '/events', label: 'Events', icon: 'calendar' },
    { href: '/chats', label: 'Chats', icon: 'chat' },
    { href: '/notifications', label: 'Notifications', icon: 'bell' },
    { href: '/settings', label: 'Settings', icon: 'settings' },
  ];
  const TABS: { href: string; label: string; icon: IconName }[] = [
    { href: HOME_PATH, label: 'Home', icon: 'home' },
    { href: '/groups', label: 'Groups', icon: 'groups' },
    { href: '/events', label: 'Events', icon: 'calendar' },
    { href: '/inbox', label: 'Chats', icon: 'chat' },
    { href: '/notifications', label: 'Alerts', icon: 'bell' },
  ];

  function isActive(href: string): boolean {
    if (href === HOME_PATH) return currentPath === HOME_PATH;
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

<div class={['shell', { 'no-sidebar': hideSidebar }]}>
  <header class="top">
    <CommunityMark {site} />
    <div class="tools">
      <button type="button" class="tool" aria-haspopup="dialog" aria-label="Find people" title="Find people" onclick={() => (findingPeople = true)}>
        <Icon name="search" size={22} />
      </button>
      {#if runsCommunity}
        <a class="tool narrow" href="/community" aria-label="Run {site.name}" title="Run {site.name}" aria-current={currentPath.startsWith('/community') ? 'page' : undefined}><Icon name="crown" size={22} /></a>
      {/if}
      <a class="tool narrow" href="/settings" aria-label="Settings" title="Settings" aria-current={currentPath.startsWith('/settings') ? 'page' : undefined}><Icon name="settings" size={22} /></a>
      <a class="tool narrow me-tool" href={profilePath(me.handle)} aria-label="Your profile, {me.displayName}" title="Your profile">
        <Avatar name={me.displayName} seed={me.did} src={me.avatarUrl} size={32} />
      </a>
    </div>
  </header>

  <nav class="rail" aria-label={site.name}>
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
    {#if runsCommunity}
      <a href="/community" class="rail-item" aria-current={currentPath.startsWith('/community') ? 'page' : undefined} title="Run {site.name}">
        <span class="rail-icon"><Icon name="crown" size={22} /></span>
        <span class="rail-label">Run {site.name}</span>
      </a>
    {/if}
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
    <a href={profilePath(me.handle)} class="rail-item me" aria-current={currentPath === profilePath(me.handle) ? 'page' : undefined} aria-label="Your profile, {me.displayName}" title="How others see you in {site.name}">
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

  <nav class="tabbar" aria-label={site.name}>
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
  /* `--site-nav` is the height of the header (base.css). */
  .shell {
    --rail: 0px;
    --side: 0px;
    min-height: 100dvh;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: var(--site-nav) 1fr;
    grid-template-areas: 'top' 'main';
  }
  .top {
    grid-area: top;
    position: sticky;
    top: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    height: var(--site-nav);
    padding: 0 max(var(--space-md), env(safe-area-inset-right)) 0 max(var(--space-md), env(safe-area-inset-left));
    background: var(--surface);
    border-bottom: 1px solid var(--line);
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .tool {
    display: grid;
    place-items: center;
    text-decoration: none;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-md);
    background: none;
    color: var(--ink-soft);
    cursor: pointer;
  }
  .tool:hover {
    background: var(--surface-alt);
    color: var(--ink);
  }
  .tool[aria-current='page'] {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .main {
    grid-area: main;
    min-width: 0;
    width: 100%;
    max-width: 720px;
    margin: 0 auto;
    /* Starts under the app's "new version" card while it is up (under the nav; PwaLayer sets --pwa-top). */
    padding: calc(var(--space-lg) + var(--pwa-top, 0px)) var(--space-lg) calc(96px + env(safe-area-inset-bottom));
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
      grid-template-areas: 'top top' 'rail main';
    }
    .narrow {
      display: none;
    }
    .tabbar {
      display: none;
    }
    .main {
      /* Starts under the app's "new version" card while it is up (top right; PwaLayer sets --pwa-top). */
      padding: calc(var(--space-xl) + var(--pwa-top, 0px)) var(--space-xl) var(--space-xxxl);
    }
    .rail {
      grid-area: rail;
      position: sticky;
      top: var(--site-nav);
      height: calc(100dvh - var(--site-nav));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: var(--space-xs);
      /* The first item lines up with the top of the main column. */
      padding: var(--space-xl) var(--space-md) var(--space-lg);
      border-right: 1px solid var(--line);
      scrollbar-width: thin;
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
      grid-template-areas: 'top top top' 'rail main side';
    }
    .shell.no-sidebar {
      grid-template-columns: var(--rail) minmax(0, 1fr);
      grid-template-areas: 'top top' 'rail main';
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
      top: var(--site-nav);
      height: calc(100dvh - var(--site-nav));
      overflow-y: auto;
      padding: calc(var(--space-xl) + var(--pwa-top, 0px)) var(--space-lg) var(--space-xl);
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
