<!-- A fieldset of radio cards: one choice from a few, each with a short explanation. -->
<script lang="ts" generics="T extends string">
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Option {
    value: T;
    label: string;
    description?: string;
    icon?: IconName;
  }

  interface Props {
    legend: string;
    options: readonly Option[];
    value?: T;
    hint?: string;
    columns?: number;
    onchange?: (value: T) => void;
  }

  let { legend, options, value = $bindable(), hint, columns = 1, onchange }: Props = $props();
  const name = $props.id();
</script>

<fieldset class="radio-group">
  <legend>{legend}</legend>
  {#if hint}<p class="hint">{hint}</p>{/if}
  <div class="options" style:--cols={columns}>
    {#each options as option (option.value)}
      <label class={['option', { selected: value === option.value }]}>
        <input type="radio" {name} value={option.value} bind:group={value} onchange={() => onchange?.(option.value)} />
        {#if option.icon}<span class="icon"><Icon name={option.icon} /></span>{/if}
        <span class="text">
          <span class="label">{option.label}</span>
          {#if option.description}<span class="desc">{option.description}</span>{/if}
        </span>
      </label>
    {/each}
  </div>
</fieldset>

<style>
  .radio-group {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  legend {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
    padding: 0;
    margin-bottom: var(--space-xs);
  }
  .hint {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    margin-bottom: var(--space-sm);
  }
  .options {
    display: grid;
    /* A floor on the column width: on a phone, three columns would break their labels apart letter by letter. */
    grid-template-columns: repeat(auto-fit, minmax(min(100%, max(8.5rem, calc(100% / var(--cols) - var(--space-sm)))), 1fr));
    gap: var(--space-sm);
  }
  .option {
    display: flex;
    align-items: flex-start;
    gap: var(--space-md);
    padding: var(--space-md);
    min-height: 44px;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
    cursor: pointer;
  }
  .option:hover {
    background: var(--surface-alt);
  }
  .option.selected {
    border-color: var(--primary-strong);
    background: color-mix(in srgb, var(--primary) 45%, var(--surface));
  }
  .option:has(input:focus-visible) {
    outline: 3px solid var(--focus);
    outline-offset: 1px;
  }
  input {
    appearance: none;
    flex: none;
    width: 20px;
    height: 20px;
    margin: 2px 0 0;
    border-radius: 50%;
    border: 1.5px solid var(--control-line);
    background: var(--surface);
    display: grid;
    place-content: center;
  }
  input:checked {
    border-color: var(--primary-strong);
  }
  input:checked::after {
    content: '';
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--primary-strong);
  }
  input:focus-visible {
    outline: none;
  }
  .icon {
    color: var(--ink-soft);
    display: grid;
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
</style>
