<!--
  One kind of notification and how it reaches the person: push notifications on their devices and the
  Notifications list, the list only, or not at all. Shows the choice at once and goes back if saving fails.
-->
<script lang="ts">
  import type { NotifyLevel } from '@dogpark/shared';

  interface Props {
    label: string;
    description?: string;
    value: NotifyLevel;
    disabled?: boolean;
    /** Saves the choice; answers false when it failed, which puts the old choice back. */
    onchange: (level: NotifyLevel) => Promise<boolean> | boolean;
  }

  let { label, description, value, disabled = false, onchange }: Props = $props();
  const uid = $props.id();
  // Follows the saved value, and shows a new choice while it is being saved.
  let shown = $derived(value);

  const OPTIONS: { value: NotifyLevel; label: string }[] = [
    { value: 'push', label: 'Push and list' },
    { value: 'app', label: 'List only' },
    { value: 'off', label: 'Off' },
  ];

  async function pick(level: NotifyLevel) {
    if (level === shown) return;
    shown = level;
    if (!(await onchange(level))) shown = value;
  }
</script>

<fieldset class="level-row" aria-describedby={description ? `${uid}-desc` : undefined}>
  <legend class="visually-hidden">{label}</legend>
  <div class="text" aria-hidden="true">
    <span class="label">{label}</span>
    {#if description}<span class="desc">{description}</span>{/if}
  </div>
  {#if description}<span id="{uid}-desc" class="visually-hidden">{description}</span>{/if}
  <div class="segments">
    {#each OPTIONS as option (option.value)}
      <label class={['segment', { selected: shown === option.value }]}>
        <input type="radio" name={uid} value={option.value} checked={shown === option.value} {disabled} onchange={() => pick(option.value)} />
        {option.label}
      </label>
    {/each}
  </div>
</fieldset>

<style>
  .level-row {
    border: 0;
    margin: 0;
    padding: var(--space-md) 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .text {
    display: flex;
    flex-direction: column;
  }
  .label {
    font-weight: var(--weight-semibold);
  }
  .desc {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .segments {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border: 1px solid var(--control-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    overflow: hidden;
  }
  .segment {
    display: grid;
    place-items: center;
    min-height: 44px;
    padding: var(--space-xs) var(--space-sm);
    text-align: center;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    color: var(--ink-soft);
    cursor: pointer;
  }
  .segment + .segment {
    border-left: 1px solid var(--control-line);
  }
  .segment:hover {
    background: var(--surface-alt);
  }
  .segment.selected {
    background: color-mix(in srgb, var(--primary) 55%, var(--surface));
    color: var(--ink);
  }
  .segment:has(input:focus-visible) {
    outline: 3px solid var(--focus);
    outline-offset: -3px;
  }
  .segment:has(input:disabled) {
    cursor: default;
    opacity: 0.6;
  }
  input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    pointer-events: none;
  }
</style>
