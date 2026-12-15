<!-- A native checkbox with a large label hit area and an optional description. -->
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
</script>

<label class={['check', { disabled }]}>
  <input
    type="checkbox"
    bind:checked
    {disabled}
    aria-describedby={description ? `${uid}-desc` : undefined}
    onchange={() => onchange?.(checked)}
  />
  <span class="text">
    <span class="label">{label}</span>
    {#if description}<span id="{uid}-desc" class="desc">{description}</span>{/if}
  </span>
</label>

<style>
  .check {
    display: flex;
    align-items: flex-start;
    gap: var(--space-md);
    min-height: 44px;
    padding: var(--space-sm) 0;
    cursor: pointer;
  }
  .check.disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
  input {
    appearance: none;
    flex: none;
    width: 22px;
    height: 22px;
    margin: 1px 0 0;
    border: 1.5px solid var(--control-line);
    border-radius: 7px;
    background: var(--surface);
    display: grid;
    place-content: center;
    cursor: inherit;
  }
  input::after {
    content: '';
    width: 11px;
    height: 6px;
    border-left: 2.5px solid var(--on-primary);
    border-bottom: 2.5px solid var(--on-primary);
    rotate: -45deg;
    translate: 0 -1px;
    scale: 0;
  }
  input:checked {
    background: var(--primary-strong);
    border-color: var(--primary-strong);
  }
  input:checked::after {
    scale: 1;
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
</style>
