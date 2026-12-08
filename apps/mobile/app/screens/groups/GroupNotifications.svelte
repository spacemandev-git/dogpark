<!--
  A group's notification settings: for each kind of notification, whether it alerts the phone and
  shows in the app, shows in the app only, or not at all. Each change saves as it is made.
-->
<script lang="ts">
  import { GROUP_NOTIFY_DEFAULTS, type GroupNotifySettings, type NotifyLevel } from '@dogpark/shared';
  import type { Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Button from '../../ui/Button.svelte';
  import NotifyLevelRow from '../../components/NotifyLevelRow.svelte';
  import { sameSettings } from '../../lib/notify.ts';
  import { toastError } from '../../ui/toast.ts';

  let { source, groupName, canManageMembers, onretry, onchange }: {
    source: Source<GroupNotifySettings>;
    groupName: string;
    /** Join requests are only sent to people who can let members in. */
    canManageMembers: boolean;
    onretry: () => void;
    onchange: (settings: GroupNotifySettings) => Promise<void>;
  } = $props();

  /** What was just chosen, shown until the saved row comes back (or the save fails). */
  let local = $state<GroupNotifySettings | null>(null);

  $effect(() => {
    if (local && $source.status === 'ready' && sameSettings(local, $source.value)) local = null;
  });

  const ROWS: { key: keyof GroupNotifySettings; title: string; description: string }[] = [
    { key: 'posts', title: 'New posts', description: 'Every new post in the group.' },
    { key: 'comments', title: 'Comments and replies', description: 'Comments on your posts and replies to your comments.' },
    { key: 'mentions', title: 'Mentions', description: 'Someone mentions you in a post, comment or channel.' },
    { key: 'events', title: 'New events', description: 'Someone plans a new event in the group.' },
    { key: 'requests', title: 'Join requests', description: 'Someone asks to join. Only people who can let members in are told.' },
  ];

  async function save(next: GroupNotifySettings) {
    local = next;
    try {
      await onchange(next);
    } catch (e) {
      local = null;
      toastError(e);
    }
  }

  const allOff: GroupNotifySettings = { posts: 'off', comments: 'off', mentions: 'off', events: 'off', requests: 'off' };
</script>

<Screen title="Notifications" subtitle={groupName}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(saved: GroupNotifySettings)}
      {@const s = local ?? saved}
      <scrollView>
        <stackLayout paddingTop={8} paddingBottom={32}>
          <label text="Alerts reach your phone. Everything you keep on is also listed under Alerts in the app." class="caption soft" textWrap={true} margin="0 16 8 16" />
          {#each ROWS.filter((r) => r.key !== 'requests' || canManageMembers) as r (r.key)}
            <NotifyLevelRow title={r.title} description={r.description} level={s[r.key]} onchange={(level: NotifyLevel) => save({ ...s, [r.key]: level })} />
          {/each}
          <gridLayout rows="auto" columns="*, 8, *" margin="16 16 0 16">
            <Button col={0} text="Turn all off" variant="quiet" disabled={sameSettings(s, allOff)} ontap={() => save(allOff)} />
            <Button col={2} text="Back to defaults" variant="soft" disabled={sameSettings(s, GROUP_NOTIFY_DEFAULTS)} ontap={() => save({ ...GROUP_NOTIFY_DEFAULTS })} />
          </gridLayout>
          <label text="By default you are told about comments, mentions, new events and join requests, but not every new post." class="caption faint" textWrap={true} margin="12 16 0 16" />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
