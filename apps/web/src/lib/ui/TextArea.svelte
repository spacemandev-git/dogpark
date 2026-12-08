<!-- A labelled multi-line input with a character counter when `maxlength` is set. -->
<script lang="ts">
  import type { HTMLTextareaAttributes } from 'svelte/elements';

  interface Props extends Omit<HTMLTextareaAttributes, 'value'> {
    label: string;
    value?: string;
    hint?: string;
    error?: string | null;
    hideLabel?: boolean;
  }

  let { label, value = $bindable(''), hint, error, hideLabel = false, rows = 4, maxlength, class: className = '', ...rest }: Props = $props();
  const uid = $props.id();
  const describedBy = $derived([hint ? `${uid}-hint` : '', error ? `${uid}-error` : ''].filter(Boolean).join(' ') || undefined);
</script>

<div class={['field', className]}>
  <label for="{uid}-ta" class={{ 'visually-hidden': hideLabel }}>{label}</label>
  <textarea id="{uid}-ta" bind:value {rows} {maxlength} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} class={{ invalid: !!error }} {...rest}></textarea>
  <div class="meta">
    {#if hint}<p id="{uid}-hint" class="hint">{hint}</p>{/if}
    {#if maxlength}<span class="count" aria-hidden="true">{value.length} / {maxlength}</span>{/if}
  </div>
  {#if error}<p id="{uid}-error" class="error">{error}</p>{/if}
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }
  label {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
  }
  textarea {
    width: 100%;
    padding: var(--space-md);
    border: 1px solid var(--control-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    resize: vertical;
    line-height: 1.5;
  }
  textarea:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 1px;
  }
  textarea::placeholder {
    color: var(--ink-muted);
  }
  textarea.invalid {
    border-color: var(--danger);
  }
  .meta {
    display: flex;
    justify-content: space-between;
    gap: var(--space-md);
  }
  .hint,
  .count {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .count {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  .error {
    font-size: var(--text-sm);
    color: var(--danger);
    font-weight: var(--weight-semibold);
  }
</style>
