<!--
  A group: banner, name and join state, then Posts, Events, Channels, Members and About. What a
  visitor sees depends on the group's visibility; what a member can do depends on their powers.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { formatDistance, LIMITS } from '@dogpark/shared';
  import type { ShareLocationResult } from '@dogpark/client-core';
  import type { GroupData, Source } from '../../data/types.ts';
  import { mediaSrc } from '../../data/media.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import Field from '../../ui/Field.svelte';
  import Dialog from '../../ui/Dialog.svelte';
  import Flair from '../../ui/Flair.svelte';
  import PostCard from '../../components/PostCard.svelte';
  import EventCard from '../../components/EventCard.svelte';
  import AreaMap from '../../components/AreaMap.svelte';
  import PostingNotice from '../../components/PostingNotice.svelte';
  import PersonLine from '../../components/PersonLine.svelte';
  import { confirm } from '../../ui/dialogs.ts';
  import { toast, toastError } from '../../ui/toast.ts';
  import { plural } from '../../lib/format.ts';
  import type { HeaderAction } from '../../ui/types.ts';

  let {
    source,
    tab = 0,
    onretry,
    onpost,
    onvote,
    onperson,
    onlink,
    onevent,
    onchannel,
    oncompose,
    oncreateevent,
    oncreatechannel,
    onadmin,
    onnotifications,
    onjoin,
    onrespond,
    onleave,
    onwithdraw,
    onsharelocation,
    onopensettings,
  }: {
    source: Source<GroupData>;
    tab?: number;
    onretry: () => void;
    onpost: (uri: string) => void;
    onvote: (uri: string, option: number | null) => Promise<void>;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    onevent: (uri: string) => void;
    onchannel: (id: string) => void;
    oncompose: () => void;
    oncreateevent: () => void;
    oncreatechannel: (name: string, description: string) => Promise<void>;
    onadmin: () => void;
    /** The viewer's notification settings for this group; `canManageMembers` decides whether join requests are offered. */
    onnotifications: (groupName: string, canManageMembers: boolean) => void;
    onjoin: (message?: string) => Promise<'admitted' | 'pending'>;
    onrespond: (accept: boolean) => Promise<void>;
    onleave: () => Promise<void>;
    /** Withdraws a join request that is still waiting. */
    onwithdraw: () => Promise<void>;
    /** Shares (or updates) the viewer's last location, for a group with an area. */
    onsharelocation: () => Promise<ShareLocationResult>;
    /** Opens Dog Park's page in the phone's settings, where location can be turned back on. */
    onopensettings: () => void;
  } = $props();

  const TABS = ['Posts', 'Events', 'Channels', 'Members', 'About'];
  // svelte-ignore state_referenced_locally -- only the starting value is wanted.
  let selected = $state(tab);
  let joining = $state(false);
  let asking = $state(false);
  let joinMessage = $state('');
  /**
   * What the person just did, shown until the realtime data catches up: it applies only while the
   * group's status is still the one it was changed from.
   */
  let local = $state<{ status: 'pending' | 'member' | 'none'; from: string } | null>(null);
  let creatingChannel = $state(false);
  let channelName = $state('');
  let channelDescription = $state('');
  let channelError = $state('');

  const isAdmin = (d: GroupData) => d.viewer.powers.length > 0;
  const status = (d: GroupData) => (local && local.from === d.viewer.status ? local.status : d.viewer.status);

  function actionsFor(d: GroupData): HeaderAction[] {
    const list: HeaderAction[] = [];
    if (status(d) === 'member') {
      list.push({ icon: 'notifications', label: 'Notification settings', ontap: () => onnotifications(d.group.name, d.viewer.powers.includes('manageMembers')) });
    }
    if (isAdmin(d)) list.push({ icon: 'admin', label: 'Manage group', ontap: onadmin });
    return list;
  }

  async function join(d: GroupData) {
    if (d.group.joinPolicy === 'approval') {
      asking = true;
      return;
    }
    joining = true;
    try {
      const r = await onjoin();
      local = { status: r === 'admitted' ? 'member' : 'pending', from: d.viewer.status };
      toast(r === 'admitted' ? `You joined ${d.group.name}` : 'Request sent');
    } catch (e) {
      toastError(e);
    } finally {
      joining = false;
    }
  }

  async function sendRequest(d: GroupData) {
    joining = true;
    try {
      const r = await onjoin(joinMessage.trim() || undefined);
      local = { status: r === 'admitted' ? 'member' : 'pending', from: d.viewer.status };
      asking = false;
      toast(r === 'admitted' ? 'You joined' : 'Request sent. The admins will take a look.');
    } catch (e) {
      toastError(e);
    } finally {
      joining = false;
    }
  }

  async function respond(d: GroupData, accept: boolean) {
    try {
      await onrespond(accept);
      local = { status: accept ? 'member' : 'none', from: d.viewer.status };
    } catch (e) {
      toastError(e);
    }
  }

  async function withdraw(d: GroupData) {
    if (!(await confirm('Withdraw your request?', `The admins of ${d.group.name} will no longer see it.`, 'Withdraw'))) return;
    try {
      await onwithdraw();
      local = { status: 'none', from: d.viewer.status };
      toast('Request withdrawn');
    } catch (e) {
      toastError(e);
    }
  }

  async function leave(d: GroupData) {
    if (!(await confirm(`Leave ${d.group.name}?`, d.group.joinPolicy === 'open' ? 'You can join again any time.' : 'To come back you will need to ask or be invited again.', 'Leave'))) return;
    try {
      await onleave();
      toast(`You left ${d.group.name}`);
    } catch (e) {
      toastError(e);
    }
  }

  async function createChannel() {
    channelError = '';
    try {
      await oncreatechannel(channelName.trim(), channelDescription.trim());
      creatingChannel = false;
      channelName = '';
      channelDescription = '';
      toast('Channel created');
    } catch (e) {
      channelError = e instanceof Error ? e.message : 'Could not create the channel.';
    }
  }

  // The page has to be the root of a navigated component, so the header reads the data directly
  // and StateView sits inside the page.
  const loaded = $derived($source.status === 'ready' ? $source.value : null);

  const policyText: Record<string, string> = {
    open: 'Anyone can join.',
    approval: 'People ask to join and an admin approves them.',
    invite: 'People join only when invited.',
  };
</script>

<Screen title={loaded?.group.name ?? 'Group'} subtitle={loaded ? `@${loaded.group.handle}` : ''} actions={loaded ? actionsFor(loaded) : []}>
  <StateView state={$source} skeleton="detail" {onretry}>
  {#snippet ready(d: GroupData)}
    {@const canRead = status(d) === 'member' || d.group.visibility === 'public'}
      <gridLayout rows="auto, auto, *">
        <stackLayout row={0}>
          {#if d.group.bannerUrl}
            <image src={mediaSrc(d.group.bannerUrl)} height={120} stretch="aspectFill" accessibilityLabel="Group banner" />
          {/if}
          <gridLayout rows="auto" columns="auto, *" padding="12 16">
            <Avatar col={0} name={d.group.name} id={d.group.did} src={d.group.avatarUrl} size={56} square={true} />
            <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
              <gridLayout rows="auto" columns="auto, *">
                <Icon col={0} name={d.group.visibility === 'public' ? 'public' : 'lock'} size={16} class="soft" />
                <label col={1} text={`${d.group.visibility === 'public' ? 'Public' : 'Private'} group · ${plural(d.group.memberCount, 'member')}`} class="caption soft" marginLeft={4} />
              </gridLayout>
              {#if d.group.description}<label text={d.group.description} class="ink" textWrap={true} maxLines={2} marginTop={2} />{/if}
            </stackLayout>
          </gridLayout>
          {#if status(d) === 'none'}
            {#if d.group.joinPolicy === 'invite'}
              <InlineError kind="info" text="This group is invite only. Ask a member to invite you." margin="0 16 8 16" />
            {:else}
              <Button text={d.group.joinPolicy === 'open' ? 'Join group' : 'Ask to join'} busy={joining} margin="0 16 8 16" ontap={() => join(d)} />
            {/if}
          {:else if status(d) === 'pending'}
            <InlineError kind="info" text="Your request to join is waiting for an admin." margin="0 16 8 16" />
            <Button text="Withdraw request" variant="quiet" size="sm" margin="0 16 8 16" horizontalAlignment="left" ontap={() => withdraw(d)} />
          {:else if status(d) === 'invited'}
            <gridLayout rows="auto" columns="*, 8, *" margin="0 16 8 16">
              <Button col={0} text="Decline invite" variant="quiet" ontap={() => respond(d, false)} />
              <Button col={2} text="Accept invite" ontap={() => respond(d, true)} />
            </gridLayout>
          {/if}
        </stackLayout>

        <Segmented row={1} items={TABS} bind:selected margin="0 12 8 12" />

        <scrollView row={2}>
          <stackLayout paddingBottom={32}>
            {#if !canRead && selected !== 4}
              <EmptyState icon="lock" title="Members only" body="This is a private group. Join to see its posts, events, channels and members." />
            {:else if selected === 0}
              {#if status(d) === 'member'}
                {#if !d.viewer.posting.allowed}
                  <PostingNotice posting={d.viewer.posting} {onsharelocation} {onopensettings} margin="0 16 8 16" />
                {:else}
                  <gridLayout rows="auto" columns="auto, *" class="card" margin="0 16 8 16" ontap={oncompose} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel="Write a post">
                    <Icon col={0} name="edit" class="brand" />
                    <label col={1} text="Write something for the group" class="soft" marginLeft={12} verticalAlignment="middle" />
                  </gridLayout>
                {/if}
              {/if}
              {#if d.posts.length === 0}
                <EmptyState icon="forum" title="No posts yet" body={status(d) === 'member' ? 'Start the conversation: introduce yourself and your dog.' : 'Nobody has posted here yet.'} />
              {:else}
                {#each d.posts as item (item.post.uri)}
                  <PostCard {item} showGroup={false} onvote={(option: number | null) => onvote(item.post.uri, option)} onopen={() => onpost(item.post.uri)} {onperson} {onlink} />
                {/each}
                {#if d.postPager.hasMore}
                  <Button text="Show older posts" variant="quiet" size="sm" horizontalAlignment="center" marginBottom={16} busy={d.postPager.loadingMore} disabled={d.postPager.loadingMore} ontap={d.postPager.more} />
                {/if}
              {/if}
            {:else if selected === 1}
              {#if d.viewer.powers.includes('manageEvents')}
                <Button text="New event" variant="soft" margin="0 16 8 16" ontap={oncreateevent} />
              {/if}
              {#if d.events.length === 0}
                <EmptyState icon="event" title="No events yet" body="Meetups, walks and training sessions this group plans will be listed here." />
              {:else}
                {#each d.events as e (e.event.uri)}
                  <EventCard item={e} showGroup={false} margin="0 16 8 16" onopen={() => onevent(e.event.uri)} />
                {/each}
              {/if}
            {:else if selected === 2}
              {#if d.viewer.powers.includes('manageChannels')}
                <Button text="New channel" variant="soft" margin="0 16 8 16" ontap={() => (creatingChannel = true)} />
              {/if}
              {#if status(d) !== 'member'}
                <EmptyState icon="tag" title="Channels are for members" body="Join the group to chat live in its channels." />
              {:else if d.channels.length === 0}
                <EmptyState icon="tag" title="No channels" body="Channels are live chat rooms for the group. Admins can create them." />
              {:else}
                {#each d.channels as c (c.channel.id)}
                  <ListRow title={`# ${c.channel.name}`} subtitle={c.channel.description} badge={c.unread} chevron={true} ontap={() => onchannel(c.channel.id)} />
                {/each}
              {/if}
            {:else if selected === 3}
              {#if d.members.length === 0}
                <EmptyState icon="person" title="No members to show" body="The member list appears once people join." />
              {:else}
                <label text={plural(d.group.memberCount, 'member')} class="overline soft" margin="0 16 4 16" />
                {#each d.members as m (m.membership.id)}
                  <PersonLine user={m.user} flairs={m.roles} meta={`@${m.user.handle}`} class="row" row={true} {onperson} />
                {/each}
              {/if}
            {:else}
              <stackLayout padding="0 16">
                <label text="About" class="h3 ink" />
                <label text={d.group.description || 'This group has no description yet.'} class="ink" textWrap={true} marginTop={4} />
                <label text="Who can see it" class="h3 ink" marginTop={16} />
                <label text={d.group.visibility === 'public' ? 'Public: anyone signed in to Dog Park can read posts. Only members can post.' : 'Private: only members can see posts, events and members.'} class="soft" textWrap={true} marginTop={4} />
                <label text="How to join" class="h3 ink" marginTop={16} />
                <label text={policyText[d.group.joinPolicy] ?? ''} class="soft" textWrap={true} marginTop={4} />
                {#if d.area}
                  <label text="Who can post" class="h3 ink" marginTop={16} />
                  <label text={`Only people within ${formatDistance(d.area.radiusMeters, d.area.unit)} of this area can post, comment or send messages in channels. Everyone else who can see the group can read along.`} class="soft" textWrap={true} marginTop={4} />
                  <AreaMap map={d.map} center={d.area.center} radiusMeters={d.area.radiusMeters} height={180}
                    label={`Map of the group's area: a circle reaching ${formatDistance(d.area.radiusMeters, d.area.unit)} from its centre.`} marginTop={8} />
                {/if}
                {#if d.roles.some((r) => r.color && !r.isBot)}
                  <label text="Roles" class="h3 ink" marginTop={16} />
                  <wrapLayout marginTop={4}>
                    {#each d.roles.filter((r) => r.color && !r.isBot) as r (r.id)}
                      <Flair role={r} marginRight={6} marginBottom={6} />
                    {/each}
                  </wrapLayout>
                {/if}
                {#if status(d) === 'member'}
                  <Button text="Leave group" variant="danger" marginTop={24} ontap={() => leave(d)} />
                {/if}
              </stackLayout>
            {/if}
          </stackLayout>
        </scrollView>
      </gridLayout>
  {/snippet}
  </StateView>

  {#snippet overlay()}
    {#if loaded}
        <Dialog open={asking} title={`Ask to join ${loaded.group.name}`} body="The admins see your request and this message." onclose={() => (asking = false)}>
          <Field label="Message (optional)" bind:value={joinMessage} multiline={true} maxLength={LIMITS.joinMessageMax} hint="Hi! We live near the park with our beagle, Pickle." />
          <Button text="Send request" busy={joining} marginTop={12} ontap={() => sendRequest(loaded!)} />
        </Dialog>
        <Dialog open={creatingChannel} title="New channel" body="Every member can read and write in a new channel." onclose={() => (creatingChannel = false)}>
          <Field label="Name" bind:value={channelName} maxLength={LIMITS.channelNameMax} hint="meetups" autocapitalize="none" error={channelError} />
          <Field label="What it is for (optional)" bind:value={channelDescription} marginTop={8} />
          <Button text="Create channel" marginTop={12} disabled={!channelName.trim()} ontap={createChannel} />
        </Dialog>
    {/if}
  {/snippet}
</Screen>
