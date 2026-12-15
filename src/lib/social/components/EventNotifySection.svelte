<!--
  How one event notifies the person: changes to it, a reminder before it starts, and, for people who
  run the group's events, new RSVPs. Each change saves as it is made.
-->
<script lang="ts">
  import { REMIND_BEFORE_CHOICES, type EventNotifySettings, type NotifyLevel, type RemindBefore } from '@dogpark/shared';
  import Select from '../ui/Select.svelte';
  import NotifyLevelRow from './NotifyLevelRow.svelte';

  interface Props {
    settings: EventNotifySettings;
    /** Going or interested: reminders apply. */
    attending: boolean;
    /** Hosts and holders of `manageEvents`: new RSVPs apply. */
    isEventAdmin: boolean;
    /** Answers false when saving failed. */
    onchange: (change: Partial<EventNotifySettings>) => Promise<boolean> | boolean;
  }

  let { settings, attending, isEventAdmin, onchange }: Props = $props();

  const REMIND_LABEL: Record<RemindBefore, string> = {
    0: 'None',
    15: '15 minutes before',
    60: '1 hour before',
    180: '3 hours before',
    1440: '1 day before',
  };
  const remindOptions = REMIND_BEFORE_CHOICES.map((m) => ({ value: String(m), label: REMIND_LABEL[m] }));
  let remind = $derived(String(settings.remindBefore));

  async function onremind() {
    const minutes = Number(remind) as RemindBefore;
    if (!(await onchange({ remindBefore: minutes }))) remind = String(settings.remindBefore);
  }
</script>

<section class="notify" aria-labelledby="ev-notify">
  <h3 id="ev-notify" class="section-title">Notifications</h3>
  <NotifyLevelRow
    label="Changes to this event"
    description={isEventAdmin && !attending ? 'If it is changed or cancelled.' : 'If it is changed or cancelled, or a host answers your request to come.'}
    value={settings.updates}
    onchange={(updates: NotifyLevel) => onchange({ updates })}
  />
  {#if attending}
    <div class="remind">
      <Select label="Reminder" bind:value={remind} options={remindOptions} onchange={onremind} hint="Sent before it starts while you're going or interested." />
    </div>
  {/if}
  {#if isEventAdmin}
    <NotifyLevelRow label="New RSVPs" description="Someone says they're going or interested." value={settings.rsvps} onchange={(rsvps: NotifyLevel) => onchange({ rsvps })} />
  {/if}
</section>

<style>
  .notify {
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .notify > :global(* + *) {
    border-top: 1px solid var(--line);
  }
  .remind {
    padding: var(--space-md) 0;
  }
</style>
