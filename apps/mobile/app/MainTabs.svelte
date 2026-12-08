<!--
  The signed-in app: five tabs, each a native Frame with its own back stack, kept alive while
  hidden so switching tabs keeps each one where the person left it.
-->
<script lang="ts">
  import TabBar from './ui/TabBar.svelte';
  import Home from './screens/home/Home.svelte';
  import Groups from './screens/groups/Groups.svelte';
  import Chats from './screens/chats/Chats.svelte';
  import Events from './screens/events/Events.svelte';
  import Notifications from './screens/notifications/Notifications.svelte';
  import { currentTab, frameId, selectTab, popToRoot, type TabName } from './nav/nav.ts';
  import { tabRoots } from './nav/routes.ts';

  let { badges = {} }: { badges?: Partial<Record<TabName, number>> } = $props();

  const tabs = $derived([
    { id: 'home', label: 'Home', icon: 'home' as const, badge: badges.home },
    { id: 'groups', label: 'Groups', icon: 'groups' as const, badge: badges.groups },
    { id: 'chats', label: 'Chats', icon: 'forum' as const, badge: badges.chats },
    { id: 'events', label: 'Events', icon: 'event' as const, badge: badges.events },
    { id: 'notifications', label: 'Alerts', icon: 'notifications' as const, badge: badges.notifications },
  ]);

  const shown = (tab: TabName) => ($currentTab === tab ? 'visible' : 'collapse');

  function select(id: string) {
    const tab = id as TabName;
    if (tab === $currentTab) popToRoot(tab);
    else selectTab(tab);
  }
</script>

<!-- androidOverflowEdge "none": core 9 draws edge to edge, and the tab bar must sit above the gesture bar. -->
<gridLayout rows="*, auto" class="page" androidOverflowEdge="none" iosOverflowSafeArea={false}>
  <frame row={0} id={frameId('home')} visibility={shown('home')}><Home {...tabRoots.home()} /></frame>
  <frame row={0} id={frameId('groups')} visibility={shown('groups')}><Groups {...tabRoots.groups()} /></frame>
  <frame row={0} id={frameId('chats')} visibility={shown('chats')}><Chats {...tabRoots.chats()} /></frame>
  <frame row={0} id={frameId('events')} visibility={shown('events')}><Events {...tabRoots.events()} /></frame>
  <frame row={0} id={frameId('notifications')} visibility={shown('notifications')}><Notifications {...tabRoots.notifications()} /></frame>
  <TabBar row={1} {tabs} selected={$currentTab} onselect={select} />
</gridLayout>
