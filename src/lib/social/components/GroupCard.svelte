<!-- A group in search results and discovery: who it is for, how to get in, and how big it is. -->
<script lang="ts">
  import type { ViewerGroupStatus } from '@dogpark/shared';
  import type { GroupRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import Tag from '../ui/Tag.svelte';
  import { plural } from '../format.ts';

  interface Props {
    group: GroupRow;
    href: string;
    status?: ViewerGroupStatus;
  }

  let { group, href, status = 'none' }: Props = $props();
  const JOIN_LABEL = { open: 'Anyone can join', approval: 'Join by request', invite: 'Invite only' } as const;
</script>

<a class="group-card" {href}>
  <span class="banner">{#if group.bannerUrl}<img src={group.bannerUrl} alt="" loading="lazy" />{/if}</span>
  <span class="body">
    <span class="avatar"><Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={56} shape="rounded" /></span>
    <span class="name">{group.name}</span>
    <span class="desc">{group.description}</span>
    <span class="tags">
      <Tag icon={group.visibility === 'private' ? 'lock' : 'globe'}>{group.visibility === 'private' ? 'Private' : 'Public'}</Tag>
      <Tag>{JOIN_LABEL[group.joinPolicy as keyof typeof JOIN_LABEL] ?? 'Join by request'}</Tag>
      {#if status === 'member'}<Tag tone="brand" icon="check">Member</Tag>{:else if status === 'pending'}<Tag tone="warning">Requested</Tag>{:else if status === 'invited'}<Tag tone="success">Invited</Tag>{/if}
    </span>
    <span class="count">{plural(group.memberCount, 'member')}</span>
  </span>
</a>

<style>
  .group-card {
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    min-width: 0;
  }
  .group-card:hover {
    border-color: var(--control-line);
  }
  .group-card:hover .name {
    text-decoration: underline;
  }
  .group-card:focus-visible {
    border-radius: var(--radius-lg);
  }
  .banner {
    height: 72px;
    background: var(--primary);
    display: block;
  }
  .banner img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: 0 var(--space-lg) var(--space-lg);
  }
  .avatar {
    margin-top: -28px;
    width: max-content;
    border: 3px solid var(--surface);
    border-radius: 18px;
    background: var(--surface);
  }
  .name {
    font-weight: var(--weight-bold);
    font-size: var(--text-lg);
  }
  .desc {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
    margin-top: var(--space-xs);
  }
  .count {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    font-weight: var(--weight-semibold);
  }
</style>
