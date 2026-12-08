<!-- A labelled single-line input with hint, error and optional fixed prefix or suffix text. -->
<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props extends Omit<HTMLInputAttributes, 'value' | 'prefix'> {
    label: string;
    value?: string;
    hint?: string;
    error?: string | null;
    prefix?: string;
    suffix?: string;
    icon?: IconName;
    hideLabel?: boolean;
  }

  let { label, value = $bindable(''), hint, error, prefix, suffix, icon, hideLabel = false, id, class: className = '', ...rest }: Props = $props();
  const uid = $props.id();
  const inputId = $derived(id ?? `${uid}-input`);
  const describedBy = $derived([hint ? `${uid}-hint` : '', error ? `${uid}-error` : ''].filter(Boolean).join(' ') || undefined);
</script>

<div class={['field', className]}>
  <label for={inputId} class={{ 'visually-hidden': hideLabel }}>{label}</label>
  <div class={['control', { invalid: !!error, 'has-icon': !!icon }]}>
    {#if icon}<span class="lead"><Icon name={icon} size={18} /></span>{/if}
    {#if prefix}<span class="affix">{prefix}</span>{/if}
    <input id={inputId} bind:value aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} {...rest} />
    {#if suffix}<span class="affix">{suffix}</span>{/if}
  </div>
  {#if hint}<p id="{uid}-hint" class="hint">{hint}</p>{/if}
  {#if error}<p id="{uid}-error" class="error"><Icon name="alert" size={16} />{error}</p>{/if}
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
  .control {
    display: flex;
    align-items: center;
    min-height: 48px;
    border: 1px solid var(--control-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    overflow: hidden;
  }
  .control:focus-within {
    outline: 3px solid var(--focus);
    outline-offset: 1px;
  }
  .control.invalid {
    border-color: var(--danger);
  }
  input {
    flex: 1;
    min-width: 0;
    height: 46px;
    padding: 0 var(--space-md);
    border: 0;
    background: transparent;
  }
  input:focus-visible {
    outline: none;
  }
  input::placeholder {
    color: var(--ink-muted);
  }
  .lead {
    padding-left: var(--space-md);
    color: var(--ink-soft);
    display: grid;
  }
  .has-icon input {
    padding-left: var(--space-sm);
  }
  .affix {
    padding: 0 var(--space-md);
    color: var(--ink-soft);
    background: var(--surface-alt);
    align-self: stretch;
    display: flex;
    align-items: center;
    font-size: var(--text-sm);
    white-space: nowrap;
  }
  .hint {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .error {
    display: flex;
    gap: var(--space-xs);
    align-items: center;
    font-size: var(--text-sm);
    color: var(--danger);
    font-weight: var(--weight-semibold);
  }
</style>
