<!-- A labelled native select, styled to match the inputs. -->
<script lang="ts">
  import type { HTMLSelectAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';

  interface Props extends Omit<HTMLSelectAttributes, 'value'> {
    label: string;
    value?: string;
    options: readonly { value: string; label: string }[];
    hint?: string;
    hideLabel?: boolean;
  }

  let { label, value = $bindable(''), options, hint, hideLabel = false, class: className = '', ...rest }: Props = $props();
  const uid = $props.id();
</script>

<div class={['field', className]}>
  <label for="{uid}-sel" class={{ 'visually-hidden': hideLabel }}>{label}</label>
  <div class="wrap">
    <select id="{uid}-sel" bind:value aria-describedby={hint ? `${uid}-hint` : undefined} {...rest}>
      {#each options as option (option.value)}
        <option value={option.value}>{option.label}</option>
      {/each}
    </select>
    <span class="chev"><Icon name="chevronDown" size={18} /></span>
  </div>
  {#if hint}<p id="{uid}-hint" class="hint">{hint}</p>{/if}
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    min-width: 0;
  }
  label {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
  }
  .wrap {
    position: relative;
  }
  select {
    appearance: none;
    width: 100%;
    min-height: 48px;
    padding: 0 44px 0 var(--space-md);
    border: 1px solid var(--control-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    cursor: pointer;
  }
  select:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 1px;
  }
  .chev {
    position: absolute;
    right: var(--space-md);
    top: 50%;
    translate: 0 -50%;
    pointer-events: none;
    color: var(--ink-soft);
  }
  .hint {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
</style>
