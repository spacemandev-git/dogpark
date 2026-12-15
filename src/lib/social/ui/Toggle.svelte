<!-- An on/off switch with a label and optional description. The whole row is the hit target. -->
<script lang="ts">
  interface Props {
    label: string;
    description?: string;
    checked?: boolean;
    disabled?: boolean;
    onchange?: (checked: boolean) => void;
  }

  let { label, description, checked = $bindable(false), disabled = false, onchange }: Props = $props();
  const uid = $props.id();

  function toggle() {
    checked = !checked;
    onchange?.(checked);
  }
</script>

<div class="toggle-row">
  <div class="text">
    <span id="{uid}-label" class="label">{label}</span>
    {#if description}<span id="{uid}-desc" class="desc">{description}</span>{/if}
  </div>
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-labelledby="{uid}-label"
    aria-describedby={description ? `${uid}-desc` : undefined}
    {disabled}
    class="switch"
    onclick={toggle}
  >
    <span class="knob"></span>
  </button>
</div>

<style>
  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-lg);
    min-height: 44px;
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .label {
    font-weight: var(--weight-semibold);
  }
  .desc {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .switch {
    flex: none;
    position: relative;
    width: 52px;
    height: 32px;
    border-radius: var(--radius-pill);
    border: 1px solid var(--control-line);
    background: var(--surface-alt);
    cursor: pointer;
    padding: 0;
    /* Extends the hit area to 44px without changing the look. */
    outline-offset: 2px;
  }
  .switch::before {
    content: '';
    position: absolute;
    inset: -7px -2px;
  }
  .knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--ink-soft);
    transition: translate 150ms ease;
  }
  .switch[aria-checked='true'] {
    background: var(--primary-strong);
    border-color: var(--primary-strong);
  }
  .switch[aria-checked='true'] .knob {
    translate: 20px 0;
    background: var(--on-primary);
  }
  .switch:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .switch:focus-visible {
    border-radius: var(--radius-pill);
  }
</style>
