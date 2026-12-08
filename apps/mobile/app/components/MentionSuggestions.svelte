<!-- People matching the @handle being typed. Tapping one inserts it. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { UserSummary } from '@dogpark/shared';
  import Avatar from '../ui/Avatar.svelte';
  let { people, onpick, ...rest }: { people: UserSummary[]; onpick: (p: UserSummary) => void; [key: string]: unknown } = $props();
</script>

{#if people.length}
  <stackLayout {...rest} class="card" padding={4} accessibilityLabel="Suggestions">
    {#each people as p (p.did)}
      <gridLayout columns="auto, *" minHeight={48} padding={6} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`Mention ${p.displayName}, ${p.handle}`} ontap={() => onpick(p)}>
        <Avatar col={0} name={p.displayName} id={p.did} src={p.avatarUrl} size={32} />
        <stackLayout col={1} marginLeft={10} verticalAlignment="middle">
          <label text={p.displayName} class="ink w-semibold" />
          <label text={`@${p.handle}`} class="caption soft" />
        </stackLayout>
      </gridLayout>
    {/each}
  </stackLayout>
{/if}
