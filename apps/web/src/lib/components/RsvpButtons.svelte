<!-- RSVP choices. On events that need approval, "Going" becomes a request until an event admin accepts it. -->
<script lang="ts">
  import type { RsvpStatus } from '@dogpark/shared';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props {
    status: RsvpStatus | null;
    requiresApproval?: boolean;
    full?: boolean;
    disabled?: boolean;
    onchange: (status: Exclude<RsvpStatus, 'requested'>) => void;
  }

  let { status, requiresApproval = false, full = false, disabled = false, onchange }: Props = $props();
  const choices = $derived<{ value: Exclude<RsvpStatus, 'requested'>; label: string; icon: IconName }[]>([
    { value: 'going', label: requiresApproval ? 'Ask to go' : 'Going', icon: 'check' },
    { value: 'interested', label: 'Interested', icon: 'sparkle' },
    { value: 'declined', label: "Can't go", icon: 'close' },
  ]);
</script>

<div class="rsvp" role="group" aria-label="Your RSVP">
  {#each choices as choice (choice.value)}
    {@const pressed = status === choice.value || (choice.value === 'going' && status === 'requested')}
    <button
      type="button"
      class={['choice', choice.value, { pressed }]}
      aria-pressed={pressed}
      disabled={disabled || (choice.value === 'going' && full && status !== 'going')}
      onclick={() => onchange(choice.value)}
    >
      <Icon name={choice.icon} size={18} />
      {choice.value === 'going' && status === 'requested' ? 'Requested' : choice.label}
    </button>
  {/each}
</div>

<style>
  .rsvp {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--space-sm);
    container-type: inline-size;
  }
  /* On a phone the icons go before the words wrap; the labels carry the meaning on their own. */
  @container (max-width: 380px) {
    .choice :global(svg) {
      display: none;
    }
  }
  @container (max-width: 250px) {
    .choice {
      font-size: var(--text-sm);
    }
  }
  .choice {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 48px;
    padding: 0 var(--space-sm);
    border-radius: var(--radius-md);
    border: 1px solid var(--control-line);
    background: var(--surface);
    font-weight: var(--weight-bold);
    white-space: nowrap;
    cursor: pointer;
  }
  .choice:hover:not(:disabled) {
    background: var(--surface-alt);
  }
  .choice.pressed {
    background: var(--primary);
    border-color: var(--primary-strong);
    color: var(--primary-ink);
  }
  .choice.declined.pressed {
    background: var(--surface-alt);
    color: var(--ink);
    border-color: var(--control-line);
  }
  .choice:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
