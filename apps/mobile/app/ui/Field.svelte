<!--
  A labelled text input: single line or multi-line, with help text, an error and an optional
  character counter. The visible label is also the accessibility label.
-->
<script lang="ts">
  import { AccessibilityLiveRegion } from '@nativescript/core';
  let {
    label,
    value = $bindable(''),
    hint = '',
    help = '',
    error = '',
    multiline = false,
    secure = false,
    keyboard = 'text',
    autocapitalize = 'sentences',
    autocorrect = true,
    maxLength = 0,
    returnKey = 'done',
    editable = true,
    onreturn,
    onchange,
    ...rest
  }: {
    label: string;
    value?: string;
    hint?: string;
    help?: string;
    error?: string;
    multiline?: boolean;
    secure?: boolean;
    keyboard?: 'text' | 'number' | 'email' | 'url' | 'phone' | 'integer';
    autocapitalize?: 'none' | 'words' | 'sentences' | 'allcharacters';
    autocorrect?: boolean;
    maxLength?: number;
    returnKey?: 'done' | 'next' | 'go' | 'search' | 'send';
    editable?: boolean;
    onreturn?: () => void;
    onchange?: (value: string) => void;
    [key: string]: unknown;
  } = $props();

  function changed(e: { value: string }) {
    // Setting `text` from code also raises textChange; only what the person typed is a change.
    // (Otherwise a value filled in for them, like a group address from its name, counts as typed.)
    if (e.value === value) return;
    value = e.value;
    onchange?.(e.value);
  }
</script>

<stackLayout {...rest}>
  <gridLayout rows="auto" columns="*, auto">
    <label col={0} text={label} class="field-label soft" accessibilityHidden={true} />
    {#if maxLength > 0}
      <label col={1} text={`${value.length}/${maxLength}`} class="caption {value.length > maxLength ? 'danger' : 'faint'}" accessibilityHidden={true} />
    {/if}
  </gridLayout>
  {#if multiline}
    <textView
      class="field {error ? 'invalid' : ''}"
      text={value}
      {hint}
      {editable}
      autocapitalizationType={autocapitalize}
      autocorrect={autocorrect}
      accessibilityLabel={label}
      accessibilityHint={error || help}
      ontextChange={changed}
    />
  {:else}
    <textField
      class="field {error ? 'invalid' : ''}"
      text={value}
      {hint}
      {editable}
      secure={secure}
      keyboardType={keyboard === 'text' ? undefined : keyboard}
      autocapitalizationType={autocapitalize}
      autocorrect={autocorrect}
      returnKeyType={returnKey}
      maxLength={maxLength > 0 ? maxLength : undefined}
      accessibilityLabel={label}
      accessibilityHint={error || help}
      ontextChange={changed}
      onreturnPress={() => onreturn?.()}
    />
  {/if}
  {#if error}
    <label text={error} class="field-help danger" textWrap={true} accessibilityLiveRegion={AccessibilityLiveRegion.Polite} />
  {:else if help}
    <label text={help} class="field-help soft" textWrap={true} />
  {/if}
</stackLayout>
