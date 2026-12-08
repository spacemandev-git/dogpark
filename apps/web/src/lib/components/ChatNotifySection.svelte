<!--
  How one chat notifies: every message, the badge only, or muted for a while or until turned back
  on, and whether an alert names who sent the message. Each change saves as it is made.
-->
<script lang="ts" module>
  /** How long to mute: milliseconds from now, or `forever`; null unmutes. */
  export type ChatMuteChoice = number | 'forever' | null;
</script>

<script lang="ts">
  import type { ChatNotifySettings } from '@dogpark/shared';
  import Button from '../ui/Button.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import { fullDateTime } from '../format.ts';

  type Mode = 'all' | 'badge' | 'muted';

  interface Props {
    /** Muted until turned back on (the chat member's own flag), or, once the server reports it, muted at all. */
    muted: boolean;
    settings: ChatNotifySettings;
    now: number;
    busy?: boolean;
    /** Answers false when saving failed. */
    onmute: (mute: ChatMuteChoice) => Promise<boolean> | boolean;
    /** Unmutes and sets whether messages alert; answers false when saving failed. */
    onunmute: (push: boolean) => Promise<boolean> | boolean;
    onchange: (change: Partial<ChatNotifySettings>) => Promise<boolean> | boolean;
  }

  let { muted, settings, now, busy = false, onmute, onunmute, onchange }: Props = $props();

  const HOUR = 3_600_000;
  const DURATIONS: { value: ChatMuteChoice; label: string }[] = [
    { value: HOUR, label: '1 hour' },
    { value: 8 * HOUR, label: '8 hours' },
    { value: 24 * HOUR, label: '1 day' },
    { value: 7 * 24 * HOUR, label: '1 week' },
    { value: 'forever', label: 'Until I turn it back on' },
  ];

  const timed = $derived(settings.mutedUntil > now);
  const saved = $derived<Mode>(muted || timed ? 'muted' : settings.push ? 'all' : 'badge');
  // Follows what is saved; "Muted" can be picked first and its length after.
  let mode = $derived<Mode>(saved);

  async function choose(next: Mode) {
    if (next === 'muted' || next === saved) return;
    if (!(await onunmute(next === 'all'))) mode = saved;
  }

  let showSender = $derived(settings.showSender);
  async function setShowSender(on: boolean) {
    if (!(await onchange({ showSender: on }))) showSender = settings.showSender;
  }

  async function mute(choice: ChatMuteChoice) {
    if (!(await onmute(choice))) mode = saved;
  }
</script>

<section class="notify stack" aria-labelledby="chat-notify-title" style:--gap="var(--space-md)">
  <h2 id="chat-notify-title" class="section-title">Notifications</h2>
  <RadioGroup
    legend="When a message arrives"
    bind:value={mode}
    onchange={choose}
    options={[
      { value: 'all', label: 'Every message', description: 'An alert on your devices for each new message.' },
      { value: 'badge', label: 'Badge only, no alerts', description: 'New messages count in the Chats badge, without alerts.' },
      { value: 'muted', label: 'Muted', description: 'No alerts and no badge for a while.' },
    ]}
  />
  {#if mode === 'muted'}
    <div class="mute stack" style:--gap="var(--space-sm)">
      {#if timed}
        <p class="status">Muted until {fullDateTime(settings.mutedUntil)}</p>
      {:else if muted}
        <p class="status">Muted until you turn it back on</p>
      {:else}
        <p class="status">Mute for how long?</p>
      {/if}
      <div class="row durations" role="group" aria-label={saved === 'muted' ? 'Mute for a different length of time' : 'Mute for'}>
        {#each DURATIONS as d (d.label)}
          <Button size="sm" variant={!timed && muted && d.value === 'forever' ? 'soft' : 'secondary'} disabled={busy} onclick={() => mute(d.value)}>{d.label}</Button>
        {/each}
      </div>
    </div>
  {/if}
  <Toggle
    label="Show who sent it in alerts"
    description="Off: an alert says a message arrived without naming who sent it."
    bind:checked={showSender}
    disabled={busy}
    onchange={setShowSender}
  />
</section>

<style>
  .notify {
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .status {
    font-weight: var(--weight-semibold);
  }
  .durations {
    flex-wrap: wrap;
  }
</style>
