<!--
  The signed-in app: everything inside renders in the shell (header, rail, tab bar, chats and
  channels sidebar). Until the session is known, and while the social layout moves someone who may
  not be here, it shows the splash instead. Someone who is not yet a member of this community is
  asked to join it first (or to ask to), once per visit. Keeps the app icon's badge at what is
  unread, and this device's push registration current.
-->
<script lang="ts">
  import { page } from '$app/state';
  import Splash from '#lib/social/components/Splash.svelte';
  import { social } from '#lib/social/data/client.ts';
  import { pwa } from '#lib/social/data/pwa.svelte.ts';
  import { session } from '#lib/social/data/session.svelte.ts';
  import { onDestroy } from 'svelte';
  import AppShell from '#lib/social/shell/AppShell.svelte';
  import JoinCommunityScreen from '#lib/social/screens/JoinCommunityScreen.svelte';
  import { currentCommunity } from '#lib/social/community.svelte.ts';
  import { communityHome, loadHome } from '#lib/social/data/community.svelte.ts';
  import type { LayoutProps } from './$types';
  import { shellData } from './data.svelte.ts';

  let { children }: LayoutProps = $props();
  const data = shellData();
  const path = $derived(page.url.pathname);
  const unreadChats = $derived(data.chats.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0));

  $effect(() => pwa.setBadge(session.me?.onboarded ? data.unreadNotifications + unreadChats : 0));
  onDestroy(() => pwa.setBadge(0));

  // Browsers replace a push subscription now and then; tell the server about the new one. Only
  // where permission is already given, so this never asks.
  let pushChecked = false;
  $effect(() => {
    if (pushChecked || !session.me?.onboarded) return;
    pushChecked = true;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') void social.push.refresh().catch(() => {});
  });
  const site = $derived(currentCommunity());
  // Whose home group this is, and where the viewer stands in it; again when their groups change
  // (they joined, or their roles there changed).
  const homeRoles = $derived(data.groups.find((g) => g.did === site?.homeGroupDid) ? 'member' : 'none');
  $effect(() => {
    if (!session.me?.onboarded) return;
    void homeRoles;
    void loadHome();
  });
  const SKIP_KEY = 'dogpark.joinLater';
  let later = $state(readLater());
  function readLater(): boolean {
    try {
      return sessionStorage.getItem(SKIP_KEY) === '1';
    } catch {
      return false;
    }
  }
  function notNow() {
    later = true;
    try {
      sessionStorage.setItem(SKIP_KEY, '1');
    } catch {
      // The choice still holds until the page reloads.
    }
  }
  const askToJoin = $derived(communityHome.status === 'ready' && !communityHome.isMember && !later && !path.startsWith('/g/'));
  const hideSidebar = $derived(path.startsWith('/chats') || path.startsWith('/inbox') || /^\/g\/[^/]+\/channels\/[^/]+$/.test(path));
</script>

{#if session.me?.onboarded && site}
  {#if askToJoin && communityHome.preview}
    <JoinCommunityScreen {site} preview={communityHome.preview} onlater={notNow} />
  {:else}
    <AppShell {...data} {site} runsCommunity={communityHome.runs} currentPath={path} {hideSidebar}>
      {@render children()}
    </AppShell>
  {/if}
{:else}
  <Splash />
{/if}
