<!-- Author line: avatar, name, flairs and time. Tapping the name opens the person; in a list of people (`row`), tapping anywhere on the line does. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { RoleRow, UserRow } from '@dogpark/stdb';
  import Avatar from '../ui/Avatar.svelte';
  import Flair from '../ui/Flair.svelte';
  let {
    user,
    flairs = [],
    meta = '',
    size = 40,
    onperson,
    row = false,
    ...rest
  }: { user: UserRow; flairs?: RoleRow[]; meta?: string; size?: number; onperson?: (did: string) => void; row?: boolean; [key: string]: unknown } = $props();
  // In a row the avatar and name keep their own tap (it opens the same thing): a view given
  // `ontap={undefined}` still takes the touch on Android, so it cannot hand it on to the line.
  const open = () => onperson?.(user.did);
</script>

{#if row}
  <gridLayout rows="auto" {...rest} columns="auto, *" accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={[user.displayName || user.handle, ...flairs.map((f) => f.name), meta].filter(Boolean).join(', ')} ontap={open}>
    {@render line()}
  </gridLayout>
{:else}
  <gridLayout rows="auto" {...rest} columns="auto, *">
    {@render line()}
  </gridLayout>
{/if}

{#snippet line()}
  <Avatar col={0} name={user.displayName || user.handle} id={user.did} src={user.avatarUrl} {size} verticalAlignment="top" ontap={open} />
  <stackLayout col={1} marginLeft={10} verticalAlignment="middle">
    <wrapLayout orientation="horizontal">
      <label text={user.displayName || user.handle} class="ink w-bold" marginRight={6} accessibilityRole={row ? undefined : AccessibilityRole.Button} ontap={open} />
      {#each flairs as f (f.id)}<Flair role={f} marginRight={4} />{/each}
    </wrapLayout>
    {#if meta}<label text={meta} class="caption faint" />{/if}
  </stackLayout>
{/snippet}
