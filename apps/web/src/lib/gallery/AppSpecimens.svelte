<!-- Gallery specimens for the app-level screens: landing, onboarding, home, groups, posts, profiles, notifications, settings. -->
<script lang="ts">
  import { BIRDS, COMMENTS, DOGS, EV_PUPPY, EV_WALK, GARDEN, GROUP_STATUS, ME, MY_GROUPS, PRIYA, RUNNERS, NOTIFICATIONS, NOW, OTHER_GROUPS, PEOPLE, POSTS, TENANTS, ALL_GROUPS, CHATS } from '../fixtures/index.ts';
  import { CHANNEL_PREVIEWS, HOME_EVENTS, HOME_FEED, MY_GROUP_VIEWS, SITE_INVITE_CODES, VIEWER, VIEWER_NO_LOCATION, VIEWER_SITE_ADMIN, flairsIn, flairsOf, groupView, profileOf } from '../fixtures/views.ts';
  import { notConnected, previewComposer, previewPostActions } from './preview.svelte.ts';
  import { asMember, asPlainMember, asStatus, composerWithError, composerWithUploads } from './samples.ts';
  import LandingScreen from '../screens/LandingScreen.svelte';
  import OnboardingScreen from '../screens/OnboardingScreen.svelte';
  import HomeScreen from '../screens/HomeScreen.svelte';
  import GroupsScreen from '../screens/GroupsScreen.svelte';
  import CreateGroupScreen from '../screens/CreateGroupScreen.svelte';
  import PostScreen from '../screens/PostScreen.svelte';
  import NotificationsScreen from '../screens/NotificationsScreen.svelte';
  import SettingsScreen from '../screens/SettingsScreen.svelte';
  import InboxScreen from '../screens/InboxScreen.svelte';
  import ProfileScreen from '../screens/ProfileScreen.svelte';
  import SiteInvitesScreen from '../screens/SiteInvitesScreen.svelte';
  import { chatPath, groupPath } from '../paths.ts';
  import type { LoadStatus } from '../types.ts';

  let { id, sample }: { id: string; sample: string } = $props();
  const noop = () => {};
  const st = (s: string): LoadStatus => (s === 'loading' ? 'loading' : s === 'error' ? 'error' : 'ready');

  const post = POSTS[0]!;
  const myPost = POSTS.find((p) => p.authorDid === ME.did)!;
  const hiddenPost = POSTS.find((p) => p.hidden)!;
  const tenantsPost = POSTS.find((p) => p.groupDid === TENANTS.did)!;
  const birdsPost = { ...POSTS[1]!, groupDid: BIRDS.did };

  // Priya shares the dog walkers with the viewer, so her events there show; the bird watchers don't.
  const priyaBirdsPost = { ...POSTS[1]!, uri: POSTS[1]!.uri.replace(POSTS[1]!.authorDid, PRIYA.did), authorDid: PRIYA.did, groupDid: BIRDS.did, text: 'Two herons on the island this morning, right where the path bends.', commentCount: 0, editedAt: 0, media: '[]' };
  const priya = profileOf(PRIYA, [DOGS, BIRDS], [EV_WALK, EV_PUPPY], [POSTS.find((p) => p.authorDid === PRIYA.did)!, priyaBirdsPost]);
  const profile = $derived.by(() => {
    switch (sample) {
      case 'shares-no-group': return { profile: profileOf(PRIYA, [BIRDS], [], [priyaBirdsPost]), statusOf: () => 'none' as const };
      case 'own': return { profile: profileOf(ME, [DOGS, GARDEN, RUNNERS], [EV_WALK], POSTS.filter((p) => p.authorDid === ME.did)), statusOf: () => 'member' as const };
      case 'own-empty': return { profile: profileOf({ ...ME, bio: '' }, [], [], []), statusOf: () => 'member' as const };
      default: return { profile: priya, statusOf: (did: string) => GROUP_STATUS[did] ?? 'none' };
    }
  });

  const postView = $derived.by(() => {
    switch (sample) {
      case 'as-author': return { p: myPost, view: groupView(DOGS) };
      case 'as-member': return { p: post, view: asMember(DOGS) };
      case 'as-visitor': return { p: birdsPost, view: asStatus(BIRDS, 'none') };
      case 'area-outside':
      case 'area-denied':
        return { p: tenantsPost, view: asPlainMember(TENANTS) };
      case 'area-no-location': return { p: tenantsPost, view: asPlainMember(TENANTS) };
      case 'hidden-as-moderator': return { p: hiddenPost, view: groupView(DOGS) };
      default: return { p: post, view: groupView(DOGS) };
    }
  });
</script>

{#if id === 'landing'}
  <LandingScreen createAccountHref="#" onsignin={noop} signingIn={sample === 'signing-in'} signInError={sample === 'sign-in-error' ? "We couldn't find an account for “mayaa.bsky.social”. Check the spelling, or create a Dog Park account." : null} />
{:else if id === 'onboarding'}
  <OnboardingScreen
    step={sample.startsWith('chat') ? 'chat' : 'profile'}
    handle={ME.handle}
    initialName={sample === 'profile' ? '' : 'Maya Okafor'}
    saving={sample.endsWith('saving')}
    error={sample === 'profile-error' ? "We couldn't save your profile. Check your connection and try again." : sample === 'chat-error' ? "We couldn't back up your chat key. Your passphrase wasn't saved; try again." : null}
    onprofile={noop}
    onpassphrase={noop}
    onskipchat={noop}
  />
{:else if id === 'home'}
  {#key sample}
    <HomeScreen
      viewer={VIEWER}
      people={PEOPLE}
      feed={sample === 'empty' ? [] : HOME_FEED}
      feedStatus={st(sample)}
      hasMore={sample === 'populated' || sample === 'loading-more'}
      loadingMore={sample === 'loading-more'}
      groups={sample === 'empty' ? new Map() : MY_GROUP_VIEWS}
      {flairsOf}
      events={sample === 'empty' ? [] : HOME_EVENTS}
      eventsStatus={sample === 'events-loading' || sample === 'loading' ? 'loading' : 'ready'}
      composer={sample === 'composer-uploads' ? composerWithUploads() : sample === 'composer-error' ? composerWithError() : previewComposer()}
      actions={previewPostActions}
      now={NOW}
      onpost={noop}
      onloadmore={noop}
      onretry={noop}
    />
  {/key}
{:else if id === 'groups'}
  <GroupsScreen
    query={sample === 'discover' || sample === 'suggestions-loading' ? '' : sample === 'no-results' ? 'underwater basket weaving' : 'dog'}
    results={sample === 'results' ? ALL_GROUPS.filter((g) => /dog|walk|bird/i.test(g.name)) : sample === 'no-results' ? [] : sample === 'searching' || sample === 'search-error' ? [] : null}
    searchStatus={sample === 'searching' ? 'loading' : sample === 'search-error' ? 'error' : 'ready'}
    myGroups={MY_GROUPS}
    suggested={OTHER_GROUPS}
    suggestedStatus={sample === 'suggestions-loading' ? 'loading' : 'ready'}
    statusOf={(did) => GROUP_STATUS[did] ?? 'none'}
    onsearch={noop}
    onretry={noop}
  />
{:else if id === 'create-group'}
  <CreateGroupScreen
    handleSuffix=".groups.dogpark.space"
    addressStatus={sample === 'checking' ? 'checking' : sample === 'available' || sample === 'saving' || sample === 'error' ? 'available' : sample === 'taken' ? 'taken' : 'unknown'}
    saving={sample === 'saving'}
    error={sample === 'error' ? "The group host didn't answer, so the group wasn't created. Try again in a minute." : null}
    oncheckaddress={noop}
    onsubmit={noop}
  />
{:else if id === 'post'}
  {#key sample}
    <PostScreen
      group={postView.view.group}
      view={postView.view}
      viewer={sample === 'area-no-location' ? VIEWER_NO_LOCATION : VIEWER}
      people={PEOPLE}
      post={sample === 'loading' || sample === 'not-found' ? null : postView.p}
      status={sample === 'loading' ? 'loading' : 'ready'}
      comments={COMMENTS.filter((c) => c.postUri === postView.p.uri)}
      commentsStatus={sample === 'comments-loading' ? 'loading' : sample === 'comments-error' ? 'error' : 'ready'}
      flairsOf={flairsIn(postView.view.group.did)}
      composer={previewComposer()}
      actions={previewPostActions}
      now={NOW}
      oncomment={noop}
      ondeletecomment={noop}
      onhidecomment={noop}
      onreportcomment={noop}
      onretry={noop}
    />
  {/key}
{:else if id === 'profile'}
  <ProfileScreen
    handle={sample === 'not-found' ? 'priya.dogpak.space' : PRIYA.handle}
    profile={sample === 'loading' || sample === 'not-found' || sample === 'error' ? null : profile.profile}
    status={sample === 'loading' ? 'loading' : sample === 'not-found' ? 'notFound' : sample === 'error' ? 'error' : 'ready'}
    error={sample === 'error' ? "This profile couldn't be loaded. Check your connection and try again." : null}
    isMe={sample.startsWith('own')}
    statusOf={profile.statusOf}
    canMessage={sample === 'with-key'}
    onmessage={notConnected('Message (gallery)')}
    now={NOW}
    onretry={noop}
  />
{:else if id === 'notifications'}
  <NotificationsScreen
    notifications={sample === 'populated' || sample === 'loading-more' ? NOTIFICATIONS : []}
    status={st(sample)}
    people={PEOPLE}
    groupName={(did) => ALL_GROUPS.find((g) => g.did === did)?.name ?? 'a group'}
    hrefOf={(n) => (n.kind.startsWith('chat') ? chatPath(n.subjectUri) : groupPath(ALL_GROUPS.find((g) => g.did === n.groupDid)?.handle ?? ''))}
    hasMore={sample === 'populated' || sample === 'loading-more'}
    loadingMore={sample === 'loading-more'}
    now={NOW}
    onmarkallread={noop}
    onloadmore={noop}
    onretry={noop}
  />
{:else if id === 'settings'}
  {#key sample}
    <SettingsScreen
      viewer={sample === 'location-off' ? VIEWER_NO_LOCATION : sample === 'site-admin' ? VIEWER_SITE_ADMIN : VIEWER}
      now={NOW}
      savingProfile={sample === 'saving'}
      locationError={sample === 'location-error' ? 'Location is blocked for Dog Park in this browser. Allow it in the site settings, then try again.' : null}
      push={sample === 'push-on' ? 'on' : sample === 'push-denied' ? 'denied' : sample === 'push-unsupported' ? 'unsupported' : sample === 'install-ios' ? 'install' : 'off'}
      install={sample === 'install-available' ? 'available' : sample === 'install-ios' ? 'ios' : 'installed'}
      oninstall={noop}
      keyState={sample === 'chat-locked' ? 'locked' : sample === 'chat-not-set-up' ? 'notSetUp' : 'ready'}
      theme="system"
      passphraseError={sample === 'passphrase-error' ? "That isn't your current passphrase." : null}
      onsignouteverywhere={noop}
      signingOutEverywhere={sample === 'sign-out-everywhere'}
      signOutEverywhereError={sample === 'sign-out-everywhere-error' ? "Dog Park couldn't reach the server. Check your connection and try again." : null}
      onsaveprofile={noop}
      onupdatelocation={noop}
      onforgetlocation={noop}
      onpush={noop}
      onchangepassphrase={noop}
      ontheme={notConnected('Theme (gallery)')}
      onsignout={noop}
    />
  {/key}
{:else if id === 'site-invites'}
  {#key sample}
    <SiteInvitesScreen
      siteAdmin={sample !== 'not-site-admin'}
      codes={sample === 'empty' ? [] : SITE_INVITE_CODES}
      status={st(sample)}
      unavailable={sample === 'unavailable' ? 'Invite codes can’t be managed from here yet: the app has no admin password for its PDS (PDS_ADMIN_PASSWORD).' : null}
      justMade={sample === 'just-made' ? SITE_INVITE_CODES[0] : null}
      creating={sample === 'creating'}
      createError={sample === 'create-error' ? 'We could not reach the PDS to make an invite code. Try again in a moment.' : null}
      hasMore={sample === 'loading-more' || sample === 'populated'}
      loadingMore={sample === 'loading-more'}
      now={NOW}
      oncreate={noop}
      oncopy={noop}
      ondisable={noop}
      onloadmore={noop}
      onretry={noop}
    />
  {/key}
{:else if id === 'inbox'}
  <InboxScreen chats={sample === 'populated' ? CHATS : []} channels={sample === 'populated' ? CHANNEL_PREVIEWS : []} status={st(sample)} now={NOW} onretry={noop} />
{/if}
