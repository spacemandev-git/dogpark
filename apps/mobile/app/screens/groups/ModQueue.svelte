<!--
  Reported posts, comments and messages. Moderators can hide or unhide the reported item and mark
  the report resolved. Hiding writes a takedown label as the group, so other apps can honour it too.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { ModSubject } from '@dogpark/shared';
  import type { GroupAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { toastError } from '../../ui/toast.ts';
  import { ago, plural } from '../../lib/format.ts';

  let {
    source,
    onretry,
    onhide,
    onresolve,
    onperson,
  }: {
    source: Source<GroupAdminData>;
    onretry: () => void;
    onhide: (subject: string, hidden: boolean) => Promise<void>;
    onresolve: (subject: string) => Promise<void>;
    onperson: (did: string) => void;
  } = $props();

  let view = $state(0);
  let local = $state<Record<string, Partial<ModSubject>>>({});

  async function hide(s: ModSubject, hidden: boolean) {
    try {
      await onhide(s.subject, hidden);
      local = { ...local, [s.subject]: { ...local[s.subject], hidden } };
    } catch (e) {
      toastError(e);
    }
  }

  async function resolve(s: ModSubject) {
    try {
      await onresolve(s.subject);
      local = { ...local, [s.subject]: { ...local[s.subject], status: 'resolved' } };
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Moderation">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {@const all = d.modQueue.map((s) => ({ ...s, ...local[s.subject] }))}
      {@const list = all.filter((s) => (view === 0 ? s.status === 'open' : s.status === 'resolved'))}
      <gridLayout rows="auto, *">
        <Segmented row={0} items={['Open', 'Resolved']} bind:selected={view} margin="0 12 8 12" />
        {#if list.length === 0}
          <EmptyState row={1} icon="shield" title={view === 0 ? 'Nothing to review' : 'No resolved reports'} body={view === 0 ? 'When members report something, it appears here.' : 'Reports you resolve move here.'} />
        {:else}
          <scrollView row={1}>
            <stackLayout paddingBottom={24}>
              {#each list as s (s.subject)}
                <stackLayout class="card" margin="0 16 8 16">
                  <gridLayout rows="auto" columns="auto, *, auto">
                    {#if s.author}<Avatar col={0} name={s.author.displayName} id={s.author.did} src={s.author.avatarUrl} size={32} ontap={() => s.author && onperson(s.author.did)} />{/if}
                    <label col={1} text={s.author?.displayName ?? 'Unknown author'} class="ink w-bold" marginLeft={8} verticalAlignment="middle"
                      accessibilityRole={s.author ? AccessibilityRole.Button : undefined} ontap={() => s.author && onperson(s.author.did)} />
                    <label col={2} text={`${plural(s.reportCount, 'report')} · ${ago(s.updatedAt)}`} class="caption soft" verticalAlignment="middle" />
                  </gridLayout>
                  <label text={s.excerpt || 'The reported item is not in the index yet.'} class={s.hidden ? 'faint' : 'ink'} textWrap={true} maxLines={4} marginTop={8} />
                  {#if s.hidden}<label text="Hidden from members" class="caption warning" marginTop={4} />{/if}
                  {#if s.status === 'open'}
                    <gridLayout rows="auto" columns="*, 8, *" marginTop={12}>
                      <Button col={0} text={s.hidden ? 'Unhide' : 'Hide'} variant={s.hidden ? 'quiet' : 'danger'} ontap={() => hide(s, !s.hidden)} />
                      <Button col={2} text="Resolve" variant="soft" ontap={() => resolve(s)} />
                    </gridLayout>
                  {/if}
                </stackLayout>
              {/each}
            </stackLayout>
          </scrollView>
        {/if}
      </gridLayout>
    {/snippet}
  </StateView>
</Screen>
