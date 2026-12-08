<!--
  The group's roles in display order, each with its flair and powers. Tapping one edits it.
  The built-in member role and the Dog Park bot role cannot be edited here.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { POWER_INFO } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/stdb';
  import type { GroupAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Flair from '../../ui/Flair.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Button from '../../ui/Button.svelte';
  import { parsePowers } from '../../lib/rows.ts';

  let { source, onretry, onedit }: { source: Source<GroupAdminData>; onretry: () => void; onedit: (role: RoleRow | null) => void } = $props();

  function summary(r: RoleRow): string {
    if (r.isBot) return 'Used by Dog Park to keep its index in sync. It cannot be changed.';
    const powers = parsePowers(r.powers);
    if (r.isDefault) return 'Everyone who joins gets this role.';
    return powers.length ? powers.map((p) => POWER_INFO[p].label).join(' · ') : 'A flair only, no admin powers';
  }
</script>

<Screen title="Roles and flair" actions={[{ icon: 'add', label: 'New role', ontap: () => onedit(null) }]}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      <scrollView>
        <stackLayout paddingBottom={24}>
          <label text="Roles show as a flair next to people's names. Powers decide what a role can do." class="caption soft" textWrap={true} margin="0 16 8 16" />
          {#each d.roles as r (r.id)}
            {@const editable = !r.isBot && !r.isDefault}
            <gridLayout rows="auto" columns="*, auto" class="row" ontap={editable ? () => onedit(r) : undefined} accessible={true} accessibilityRole={editable ? AccessibilityRole.Button : AccessibilityRole.None} accessibilityLabel={`${r.name}. ${summary(r)}`}>
              <stackLayout col={0}>
                {#if r.color}<Flair role={r} horizontalAlignment="left" />{:else}<label text={r.name} class="ink w-bold" />{/if}
                <label text={summary(r)} class="caption soft" textWrap={true} marginTop={4} />
              </stackLayout>
              {#if editable}<Icon col={1} name="chevronRight" class="faint" verticalAlignment="middle" />{/if}
            </gridLayout>
          {/each}
          <Button text="New role" variant="soft" margin="16" ontap={() => onedit(null)} />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
