<!-- A group in lists and search results. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import Avatar from '../ui/Avatar.svelte';
  import Icon from '../ui/Icon.svelte';
  import { plural } from '../lib/format.ts';
  let {
    group,
    status = '',
    onopen,
    ...rest
  }: {
    group: { did: string; name: string; description: string; avatarUrl: string; visibility: string; joinPolicy: string; memberCount: number };
    status?: string;
    onopen?: () => void;
    [key: string]: unknown;
  } = $props();
  const policy = $derived(group.joinPolicy === 'open' ? 'Anyone can join' : group.joinPolicy === 'approval' ? 'Ask to join' : 'Invite only');
</script>

<gridLayout rows="auto" {...rest} columns="auto, *, auto" class="row" accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`${group.name}, ${group.visibility}, ${plural(group.memberCount, 'member')}, ${policy}${status ? `, ${status}` : ''}`} ontap={() => onopen?.()}>
  <Avatar col={0} name={group.name} id={group.did} src={group.avatarUrl} size={48} square={true} />
  <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
    <label text={group.name} class="ink w-bold" />
    <gridLayout rows="auto" columns="auto, *" marginTop={2}>
      <Icon col={0} name={group.visibility === 'public' ? 'public' : 'lock'} size={14} class="faint" />
      <label col={1} text={`${plural(group.memberCount, 'member')} · ${policy}`} class="caption soft" marginLeft={4} />
    </gridLayout>
    {#if group.description}<label text={group.description} class="caption soft" textWrap={true} maxLines={2} marginTop={2} />{/if}
  </stackLayout>
  <stackLayout col={2} verticalAlignment="middle">
    {#if status}<label text={status} class="flair accent-butter" />{:else}<Icon name="chevronRight" class="faint" />{/if}
  </stackLayout>
</gridLayout>
