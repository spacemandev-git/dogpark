<!-- Gallery sheet of the design system: every UI component and shared component in its variants. -->
<script lang="ts">
  import { FLAIR_COLORS } from '@dogpark/shared';
  import { accentFor } from '@dogpark/shared/theme';
  import { CHANNEL_MESSAGES, COMMENTS, DOGS, EMBED_LINK, EMBED_VIDEO, EVENTS, EV_WALK, JONAH, ME, MY_TICKET, NOW, PEOPLE, POSTS, PRIYA, USERS, ROLES, CH_GENERAL } from '../fixtures/index.ts';
  import { flairsIn } from '../fixtures/views.ts';
  import { buildCommentTree } from '../comments.ts';
  import { channelItems } from '../messages.ts';
  import { ICONS, type IconName } from '../icons/paths.ts';
  import { SAMPLE_UPLOADS } from './samples.ts';
  import { toasts } from '../ui/toast.svelte.ts';
  import Icon from '../icons/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import TextField from '../ui/TextField.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import Select from '../ui/Select.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import Checkbox from '../ui/Checkbox.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import Chip from '../ui/Chip.svelte';
  import Tag from '../ui/Tag.svelte';
  import FlairBadge from '../ui/FlairBadge.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import Card from '../ui/Card.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import Menu from '../ui/Menu.svelte';
  import Modal from '../ui/Modal.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Banner from '../ui/Banner.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import LoadMore from '../ui/LoadMore.svelte';
  import ProgressBar from '../ui/ProgressBar.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Logo from '../components/Logo.svelte';
  import PostCard from '../components/PostCard.svelte';
  import CommentThread from '../components/CommentThread.svelte';
  import Composer from '../components/Composer.svelte';
  import AttachmentTray from '../components/AttachmentTray.svelte';
  import EmbedCard from '../components/EmbedCard.svelte';
  import MediaGrid from '../components/MediaGrid.svelte';
  import GroupCard from '../components/GroupCard.svelte';
  import EventCard from '../components/EventCard.svelte';
  import RsvpButtons from '../components/RsvpButtons.svelte';
  import TicketQr from '../components/TicketQr.svelte';
  import MessageList from '../components/MessageList.svelte';
  import PersonName from '../components/PersonName.svelte';
  import RichText from '../components/RichText.svelte';

  let { sample }: { sample: string } = $props();
  const noop = () => {};
  const openPoll = POSTS.find((p) => p.poll && !p.myVote)!;
  const pollSpecimens = [openPoll, { ...openPoll, myVote: 1, pollTally: '[4,10,3]' }, POSTS.find((p) => p.poll && p.myVote != null)!];
  function voteNowhere() {
    toasts.show('Vote: not sent. This is the sample gallery, which isn’t connected to a server.', 'info');
    return false;
  }
  let modalOpen = $state(false);
  let sheetOpen = $state(false);
  let tab = $state('posts');
  let radio = $state<'everyone' | 'area' | 'invited'>('area');
  let chip = $state(true);
  const icons = Object.keys(ICONS) as IconName[];
  const flairs = flairsIn(DOGS.did);
  const post = POSTS[0]!;
</script>

{#snippet section(title: string)}<h2 class="section-title">{title}</h2>{/snippet}

<div class="sheet">
  {#if sample === 'controls'}
    {@render section('Buttons')}
    <div class="row wrap">
      <Button variant="primary" icon="plus">Create group</Button>
      <Button variant="secondary">Cancel</Button>
      <Button variant="soft" icon="calendar">Add event</Button>
      <Button variant="ghost">Skip for now</Button>
      <Button variant="danger" icon="trash">Delete</Button>
      <Button variant="primary" loading>Saving</Button>
      <Button variant="secondary" size="sm">Small</Button>
      <Button variant="secondary" href="#" iconEnd="chevronRight">A link</Button>
    </div>
    <div class="row wrap">
      <IconButton icon="bell" label="Notifications" badge={3} />
      <IconButton icon="settings" label="Settings" variant="soft" />
      <IconButton icon="plus" label="New" variant="primary" />
      <IconButton icon="more" label="More" variant="secondary" />
    </div>
    {@render section('Inputs')}
    <div class="grid">
      <TextField label="Display name" value="Maya Okafor" hint="Shown next to your posts." />
      <TextField label="Radius" value="0.1" inputmode="decimal" error="The radius must be between 0.3 mi and 621.4 mi." />
      <TextField label="Group address" value="laurelhurst-dogs" suffix=".groups.dogpark.space" />
      <TextField label="Search groups" icon="search" hideLabel value="" />
      <TextArea label="About" value="Morning and evening pack walks around Laurelhurst Park." hint="Up to 300 characters." />
      <Select label="Who can join" value="approval" options={[{ value: 'open', label: 'Anyone' }, { value: 'approval', label: 'People you approve' }, { value: 'invite', label: 'Invited people only' }]} />
    </div>
    {@render section('Choices')}
    <div class="grid">
      <div class="stack">
        <Toggle label="Push notifications" description="Mentions, replies and chat messages." checked />
        <Toggle label="Listed in search" checked={false} />
        <Toggle label="Disabled" disabled />
        <Checkbox label="Requires approval" description="Hosts confirm each RSVP." checked />
        <Checkbox label="Show attendee list" />
      </div>
      <RadioGroup legend="Who can post" bind:value={radio} options={[
        { value: 'everyone', label: 'Every member', description: 'Anyone in the group can post.' },
        { value: 'area', label: 'Members within an area', description: 'Members elsewhere can read along.' },
        { value: 'invited', label: 'Nobody new' },
      ]} />
    </div>
    <div class="row wrap">
      <Chip selected={chip} onclick={() => (chip = !chip)}>Going</Chip>
      <Chip icon="clock">Upcoming</Chip>
      <Chip>Past</Chip>
    </div>
    {@render section('Tabs and menu')}
    <Tabs label="Example tabs" items={[{ id: 'posts', label: 'Posts' }, { id: 'events', label: 'Events', count: 3 }, { id: 'members', label: 'Members' }]} active={tab} onselect={(t) => (tab = t)} />
    <div class="row">
      <Menu label="Post actions" items={[{ label: 'Edit', icon: 'edit', onselect: noop }, { label: 'Hide', icon: 'hide', onselect: noop }, { label: 'Delete', icon: 'trash', danger: true, onselect: noop }]} />
      <Tooltip text="Only admins can see this">
        {#snippet children({ describedby })}<button type="button" class="tip" aria-describedby={describedby}><Icon name="info" /> Hover or focus me</button>{/snippet}
      </Tooltip>
    </div>
    {@render section('Modal and sheet')}
    <div class="row">
      <Button variant="secondary" onclick={() => (modalOpen = true)}>Open modal</Button>
      <Button variant="secondary" onclick={() => (sheetOpen = true)}>Open sheet</Button>
    </div>
    <Modal bind:open={modalOpen} title="Leave this group?" description="You can ask to join again later.">
      <p>Your posts stay in the group.</p>
      {#snippet footer()}<Button variant="secondary" onclick={() => (modalOpen = false)}>Stay</Button><Button variant="danger" onclick={() => (modalOpen = false)}>Leave</Button>{/snippet}
    </Modal>
    <Modal bind:open={sheetOpen} variant="sheet" title="Share event">
      <p>Anyone with the link can see this event and RSVP.</p>
    </Modal>
  {:else if sample === 'display'}
    {@render section('Logo')}
    <div class="row wrap"><Logo size={48} /><Logo size={32} wordmark /></div>
    {@render section('Avatars')}
    <div class="row wrap">
      {#each USERS.slice(0, 8) as u (u.did)}<Avatar name={u.displayName} seed={u.did} src={u.avatarUrl} size={44} />{/each}
      <Avatar name={DOGS.name} seed={DOGS.did} shape="rounded" size={56} />
    </div>
    {@render section('Flairs and tags')}
    <div class="row wrap">
      {#each FLAIR_COLORS as c (c)}<FlairBadge name={c} color={c} emoji={c === 'green' ? '🐕' : ''} />{/each}
    </div>
    <div class="row wrap">
      <Tag tone="brand" icon="lock">Private</Tag><Tag tone="success">Going</Tag><Tag tone="warning">Requested</Tag><Tag tone="danger">Cancelled</Tag><Tag>Built in</Tag>
      <Tag accent={accentFor(ME.did)}>accentFor(me)</Tag>
    </div>
    <PersonName user={PRIYA} flairs={flairs(PRIYA.did)} showHandle />
    <PersonName user={JONAH} flairs={(ROLES[DOGS.did] ?? []).slice(0, 4)} maxFlairs={2} />
    {@render section('Cards')}
    <div class="grid">
      <Card><p>Surface card</p></Card>
      <Card tone="quiet"><p>Quiet card</p></Card>
      <Card tone="brand"><p>Brand card</p></Card>
    </div>
    <div class="grid">
      <GroupCard group={DOGS} href="#" status="member" />
      <EventCard event={EV_WALK} href="#" groupName={DOGS.name} rsvp="going" variant="tile" />
    </div>
    <EventCard event={EVENTS[1]!} href="#" groupName="Eastside Community Garden" rsvp="requested" />
    <RsvpButtons status="interested" onchange={noop} />
    {@render section('Icons')}
    <ul class="icons">
      {#each icons as name (name)}<li><Icon {name} /><span>{name}</span></li>{/each}
    </ul>
  {:else if sample === 'feedback'}
    {@render section('Banners')}
    <div class="stack">
      <Banner tone="info" title="Encrypted">Only the people in this chat can read it.</Banner>
      <Banner tone="success">Your passphrase was changed.</Banner>
      <Banner tone="warning" title="You can't post here">Only people within 0.5 mi of this group’s area can post here.</Banner>
      <Banner tone="danger" title="Couldn't save">The group host didn't answer.{#snippet action()}<Button size="sm" variant="secondary">Try again</Button>{/snippet}</Banner>
    </div>
    <InlineError message="Couldn't load posts." onretry={noop} />
    {@render section('Toasts')}
    <div class="row wrap">
      <Button variant="secondary" onclick={() => toasts.show('Link copied.', 'success')}>Success toast</Button>
      <Button variant="secondary" onclick={() => toasts.show("Couldn't send. Try again.", 'danger')}>Error toast</Button>
    </div>
    {@render section('Progress and loading')}
    <div class="stack">
      <ProgressBar value={0.62} label="Uploading walk.jpg" />
      <div class="row"><Spinner /> <span class="muted">Loading</span></div>
      <Skeleton lines={3} />
      <div class="row"><Skeleton circle width="44px" height="44px" /><Skeleton width="60%" /></div>
      <LoadMore hasMore onclick={noop} />
      <LoadMore hasMore loading onclick={noop} />
    </div>
    {@render section('Empty state')}
    <EmptyState icon="inbox" title="No notifications yet" body="Mentions, replies and invitations show up here.">
      {#snippet action()}<Button variant="secondary" href="#">Find groups</Button>{/snippet}
    </EmptyState>
  {:else}
    {@render section('Rich text')}
    <Card><RichText text={post.text} facets={JSON.parse(post.facets)} people={PEOPLE} /></Card>
    {@render section('Post card')}
    <PostCard post={post} author={PEOPLE.get(post.authorDid)} flairs={flairs(post.authorDid)} group={DOGS} groupHref="#" href="#" people={PEOPLE} canModerate now={NOW} onedit={noop} ondelete={noop} onhide={noop} onreport={noop} />
    {@render section('Polls: open, voted, closed')}
    {#each pollSpecimens as pollPost, i (i)}
      <PostCard post={pollPost} author={PEOPLE.get(pollPost.authorDid)} flairs={flairs(pollPost.authorDid)} href="#" people={PEOPLE} now={NOW} onvote={voteNowhere} />
    {/each}
    {@render section('Media and embeds')}
    <MediaGrid media={JSON.parse(POSTS[8]!.media)} />
    <EmbedCard embed={EMBED_LINK} />
    <EmbedCard embed={EMBED_VIDEO} />
    {@render section('Composer')}
    <Composer label="Write a post" placeholder="Share something with the group" uploads={SAMPLE_UPLOADS} embed={EMBED_LINK} onsubmit={noop} />
    <Composer
      label="Write a post"
      posting={{ allowed: false, reason: 'outsideArea', message: 'Only people within 0.5 mi of its area can post, comment or chat in this group, and your last location is outside it. You can still read along, or update your location if you have moved.' }}
      onsubmit={noop}
    />
    <Composer label="Message" variant="chat" encrypted replyingTo={{ name: 'Amara Nwosu', excerpt: 'Yes, 20 worked well last time.' }} onsubmit={noop} />
    <AttachmentTray uploads={SAMPLE_UPLOADS} onremove={noop} />
    {@render section('Comments (deep thread flattens)')}
    <CommentThread nodes={buildCommentTree(COMMENTS.filter((c) => c.postUri === post.uri))} people={PEOPLE} flairsOf={flairs} viewerDid={ME.did} canModerate canReply now={NOW} />
    {@render section('Messages')}
    <div class="messages">
      <MessageList label="general" messages={channelItems(CHANNEL_MESSAGES.filter((m) => m.channelId === CH_GENERAL.id))} people={PEOPLE} viewerDid={ME.did} flairsOf={flairs} lastReadSeq={36} hasOlder now={NOW} />
    </div>
    {@render section('Ticket')}
    <TicketQr code={MY_TICKET.code} eventName={EV_WALK.name} attendeeName={ME.displayName} when="Saturday, 9:00 AM" />
  {/if}
</div>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
    padding-bottom: var(--space-xxxl);
  }
  .sheet > :global(.section-title) {
    margin-top: var(--space-lg);
  }
  .row {
    display: flex;
    gap: var(--space-sm);
    align-items: center;
  }
  .wrap {
    flex-wrap: wrap;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: var(--space-lg);
    align-items: start;
  }
  .tip {
    display: inline-flex;
    gap: var(--space-xs);
    align-items: center;
    min-height: 44px;
    padding: 0 var(--space-md);
    border: 1px solid var(--control-line);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
  }
  .icons {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
    gap: var(--space-sm);
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .icons li {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-xs);
    padding: var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface);
    font-size: var(--text-xs);
    color: var(--ink-muted);
  }
  .messages {
    height: 480px;
    display: flex;
    min-width: 0;
  }
  .messages > :global(*) {
    flex: 1 1 auto;
    min-width: 0;
  }
</style>
