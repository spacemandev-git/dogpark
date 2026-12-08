<!-- Gallery specimens for group pages, channels and the admin area. -->
<script lang="ts">
  import { BUILTIN_ROLES, GROUP_NOTIFY_DEFAULTS, type GroupNotifySettings } from '@dogpark/shared';
  import { BIRDS, CHANNELS, CHANNEL_LAST_READ, CHANNEL_MESSAGES, CHANNEL_UNREAD, CH_GENERAL, CH_LEADERS, DOGS, EVENTS, GARDEN, JOIN_REQUESTS, ME, MEMBERSHIPS, MENTIONABLE, MOD_QUEUE, NOW, PEOPLE, POSTS, ROLES, RUNNERS, SOURDOUGH, TENANTS, TOOLS, INVITES } from '../fixtures/index.ts';
  import { VIEWER, VIEWER_NO_LOCATION, canSeePost, flairsIn, groupView, holdersOf, memberViews, rsvpOf } from '../fixtures/views.ts';
  import { previewComposer, previewPostActions } from './preview.svelte.ts';
  import { asMember, asModerator, asPlainMember, asStatus, composerWithUploads } from './samples.ts';
  import GroupFrame from '../screens/group/GroupFrame.svelte';
  import GroupPostsTab from '../screens/group/GroupPostsTab.svelte';
  import GroupEventsTab from '../screens/group/GroupEventsTab.svelte';
  import GroupChannelsTab from '../screens/group/GroupChannelsTab.svelte';
  import GroupMembersTab from '../screens/group/GroupMembersTab.svelte';
  import GroupAboutTab from '../screens/group/GroupAboutTab.svelte';
  import ChannelScreen from '../screens/ChannelScreen.svelte';
  import ChannelEditorScreen from '../screens/ChannelEditorScreen.svelte';
  import AdminFrame from '../screens/admin/AdminFrame.svelte';
  import AdminSettingsScreen from '../screens/admin/AdminSettingsScreen.svelte';
  import AdminRolesScreen from '../screens/admin/AdminRolesScreen.svelte';
  import RoleEditorScreen from '../screens/admin/RoleEditorScreen.svelte';
  import AdminMembersScreen from '../screens/admin/AdminMembersScreen.svelte';
  import JoinRequestsScreen from '../screens/admin/JoinRequestsScreen.svelte';
  import InvitesScreen from '../screens/admin/InvitesScreen.svelte';
  import ModerationScreen from '../screens/admin/ModerationScreen.svelte';
  import type { GroupView, LoadStatus } from '../types.ts';

  let { id, sample }: { id: string; sample: string } = $props();
  const noop = () => {};
  const st = (s: string): LoadStatus => (s === 'loading' ? 'loading' : s === 'error' ? 'error' : 'ready');
  const dogs = groupView(DOGS);
  const noPowers = asMember(DOGS);

  const postsView = $derived.by((): GroupView => {
    switch (sample) {
      case 'member':
      case 'notifications-member': return asMember(RUNNERS);
      case 'area-outside': return asPlainMember(TENANTS);
      case 'area-no-location': return asPlainMember(GARDEN);
      case 'public-visitor': return asStatus(BIRDS, 'none');
      case 'private-visitor': return asStatus({ ...GARDEN }, 'none');
      case 'requested': return asStatus(SOURDOUGH, 'pending');
      case 'invited': return asStatus(TOOLS, 'invited');
      default: return dogs;
    }
  });
  const postsOf = (v: GroupView) =>
    v.status === 'member' || v.group.visibility === 'public'
      ? POSTS.filter((p) => p.groupDid === (v.group.did === BIRDS.did ? RUNNERS.did : v.group.did) && canSeePost(p.groupDid, p.hidden, p.authorDid)).map((p) => ({ ...p, groupDid: v.group.did }))
      : [];

  const tab = $derived(id === 'group-events' ? 'events' : id === 'group-channels' ? 'channels' : id === 'group-members' ? 'members' : id === 'group-about' ? 'about' : 'posts');
  const frameView = $derived.by((): GroupView => {
    if (id === 'group-posts') return postsView;
    if (id === 'group-about') return sample === 'private-area' ? groupView(GARDEN) : sample === 'invite-only-area' ? groupView(TENANTS) : dogs;
    return sample === 'as-member' ? noPowers : dogs;
  });

  const adminSection = $derived(
    id === 'admin-settings' ? 'settings' : id === 'admin-roles' || id === 'role-editor' ? 'roles' : id === 'admin-members' ? 'members' : id === 'join-requests' ? 'requests' : id === 'invites' ? 'invites' : 'moderation',
  );
  const adminView = $derived.by((): GroupView => {
    if (sample === 'no-permission') return noPowers;
    if (sample === 'as-moderator') return asModerator(DOGS);
    if (id === 'admin-settings') {
      if (sample === 'area-on') return groupView({ ...DOGS, area: GARDEN.area });
      if (sample === 'area-km') return groupView({ ...DOGS, area: JSON.stringify({ center: { latitude: 45.5152, longitude: -122.6784 }, radiusMeters: 12_000, unit: 'km' }) });
    }
    return dogs;
  });
  const adminRole = $derived.by(() => {
    const roles = ROLES[DOGS.did] ?? [];
    if (sample === 'new') return undefined;
    if (sample === 'built-in-admin') return roles.find((r) => r.roleId === BUILTIN_ROLES.admin);
    return roles.find((r) => r.roleId === 'moderator');
  });
  const groupNotify = $derived<GroupNotifySettings>(
    sample === 'notifications-admin' ? { posts: 'app', comments: 'push', mentions: 'push', events: 'off', requests: 'app' } : GROUP_NOTIFY_DEFAULTS,
  );
  const errorText = 'The group host refused the change: your roles may have changed. Reload and try again.';
</script>

{#if id.startsWith('group-')}
  {#key `${id}-${sample}`}
    <GroupFrame
      view={frameView}
      {tab}
      invitedBy="Lena Park"
      onjoin={noop}
      oncancelrequest={noop}
      onrespondinvite={noop}
      onleave={noop}
      notifySettings={groupNotify}
      onnotifychange={() => true}
      notifyOpen={sample.startsWith('notifications-')}
    >
      {#if id === 'group-posts'}
        <GroupPostsTab
          view={postsView}
          viewer={sample === 'area-no-location' ? VIEWER_NO_LOCATION : VIEWER}
          people={PEOPLE}
          posts={sample === 'empty' || sample === 'loading' || sample === 'error' ? [] : postsOf(postsView)}
          status={st(sample)}
          hasMore={sample === 'admin'}
          flairsOf={flairsIn(postsView.group.did)}
          composer={previewComposer()}
          actions={previewPostActions}
          now={NOW}
          onpost={noop}
          onloadmore={noop}
          onretry={noop}
        />
      {:else if id === 'group-events'}
        <GroupEventsTab view={frameView} events={sample === 'populated' || sample === 'as-member' ? EVENTS.filter((e) => e.groupDid === DOGS.did || e.groupDid === RUNNERS.did) : []} {rsvpOf} status={st(sample)} now={NOW} onretry={noop} />
      {:else if id === 'group-channels'}
        <GroupChannelsTab view={frameView} channels={sample === 'loading' || sample === 'empty' ? [] : CHANNELS.filter((c) => c.groupDid === DOGS.did)} unreadOf={(c) => CHANNEL_UNREAD[c] ?? 0} status={st(sample)} now={NOW} />
      {:else if id === 'group-members'}
        <GroupMembersTab view={frameView} members={sample === 'loading' ? [] : memberViews(DOGS.did)} status={st(sample)} />
      {:else if id === 'group-about'}
        <GroupAboutTab view={frameView} map={VIEWER.map} />
      {/if}
    </GroupFrame>
  {/key}
{:else if id === 'channel'}
  {#key sample}
    <ChannelScreen
      group={DOGS}
      view={sample === 'as-member' ? noPowers : sample === 'area-outside' ? asPlainMember({ ...DOGS, area: TENANTS.area }) : dogs}
      channel={sample === 'restricted' ? CH_LEADERS : CH_GENERAL}
      viewer={VIEWER}
      people={PEOPLE}
      messages={sample === 'empty' || sample === 'loading' || sample === 'error' ? [] : CHANNEL_MESSAGES}
      status={st(sample)}
      lastReadSeq={CHANNEL_LAST_READ}
      hasOlder={sample !== 'empty'}
      loadingOlder={sample === 'loading-older'}
      flairsOf={flairsIn(DOGS.did)}
      composer={sample === 'reply-and-uploads' ? composerWithUploads() : previewComposer()}
      now={NOW}
      onsend={noop}
      onloadolder={noop}
      ondelete={noop}
      onhide={noop}
      onreport={noop}
      onretry={noop}
    />
  {/key}
{:else if id === 'channel-editor'}
  {#key sample}
    <ChannelEditorScreen view={dogs} channel={sample === 'new' ? undefined : CH_LEADERS} saving={sample === 'saving'} error={sample === 'error' ? errorText : null} onsave={noop} ondelete={sample === 'new' ? undefined : noop} />
  {/key}
{:else}
  {#key `${id}-${sample}`}
    <AdminFrame view={adminView} section={adminSection} requestCount={JOIN_REQUESTS.length} reportCount={MOD_QUEUE.filter((s) => s.status === 'open').length}>
      {#if id === 'admin-settings'}
        <AdminSettingsScreen view={adminView} viewer={VIEWER} saving={sample === 'saving'} error={sample === 'error' ? errorText : null} onsave={noop} ondelete={noop} />
      {:else if id === 'admin-roles'}
        <AdminRolesScreen view={adminView} holders={holdersOf(DOGS.did)} />
      {:else if id === 'role-editor'}
        <RoleEditorScreen view={adminView} role={adminRole} saving={sample === 'saving'} error={sample === 'error' ? errorText : null} onsave={noop} ondelete={adminRole ? noop : undefined} />
      {:else if id === 'admin-members'}
        <AdminMembersScreen view={adminView} members={memberViews(DOGS.did)} viewerDid={ME.did} now={NOW} onsetroles={noop} onremove={noop} />
      {:else if id === 'join-requests'}
        <JoinRequestsScreen view={adminView} requests={sample === 'populated' || sample === 'deciding' ? JOIN_REQUESTS : []} status={st(sample)} deciding={sample === 'deciding' ? [JOIN_REQUESTS[0]!.member.did] : []} now={NOW} ondecide={noop} onretry={noop} />
      {:else if id === 'invites'}
        <InvitesScreen
          view={adminView}
          invites={sample === 'empty' ? [] : INVITES}
          people={PEOPLE}
          searchResults={MENTIONABLE}
          memberDids={new Set(MEMBERSHIPS.filter((m) => m.groupDid === DOGS.did).map((m) => m.memberDid))}
          now={NOW}
          onsearch={noop}
          oninvite={noop}
          oncancel={noop}
        />
      {:else if id === 'moderation'}
        <ModerationScreen view={adminView} subjects={sample === 'populated' ? MOD_QUEUE : []} status={st(sample)} now={NOW} onhide={noop} onresolve={noop} onremovemember={noop} onretry={noop} />
      {/if}
    </AdminFrame>
  {/key}
{/if}
