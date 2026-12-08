<!--
  A dialog on the native <dialog> element, which gives focus trapping, Escape and inert background.
  `variant="sheet"` slides from the bottom on phones and from the right on wide screens.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import IconButton from './IconButton.svelte';

  interface Props {
    open?: boolean;
    title: string;
    description?: string;
    variant?: 'modal' | 'sheet';
    size?: 'sm' | 'md' | 'lg';
    onclose?: () => void;
    children: Snippet;
    footer?: Snippet;
  }

  let { open = $bindable(false), title, description, variant = 'modal', size = 'md', onclose, children, footer }: Props = $props();
  const uid = $props.id();
  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  });

  function onDialogClose() {
    open = false;
    onclose?.();
  }

  function onBackdrop(event: MouseEvent) {
    if (event.target === dialog) open = false;
  }
</script>

<dialog
  bind:this={dialog}
  class={['dialog', variant, size]}
  aria-labelledby="{uid}-title"
  aria-describedby={description ? `${uid}-desc` : undefined}
  onclose={onDialogClose}
  onclick={onBackdrop}
>
  <div class="panel">
    <header>
      <div class="titles">
        <h2 id="{uid}-title">{title}</h2>
        {#if description}<p id="{uid}-desc" class="desc">{description}</p>{/if}
      </div>
      <IconButton icon="close" label="Close" onclick={() => (open = false)} />
    </header>
    <div class="body">{@render children()}</div>
    {#if footer}<footer>{@render footer()}</footer>{/if}
  </div>
</dialog>

<style>
  .dialog {
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-xl);
    background: var(--surface);
    color: var(--ink);
    width: min(100% - 32px, 560px);
    max-height: min(100dvh - 32px, 860px);
  }
  .dialog.sm {
    width: min(100% - 32px, 420px);
  }
  .dialog.lg {
    width: min(100% - 32px, 760px);
  }
  .dialog::backdrop {
    background: var(--overlay);
  }
  .panel {
    display: flex;
    flex-direction: column;
    max-height: inherit;
  }
  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-lg) var(--space-md) var(--space-sm) var(--space-xl);
  }
  .titles {
    padding-top: var(--space-sm);
  }
  h2 {
    font-size: var(--text-xl);
  }
  .desc {
    color: var(--ink-soft);
    margin-top: var(--space-xs);
  }
  .body {
    padding: var(--space-sm) var(--space-xl) var(--space-xl);
    overflow-y: auto;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-xl) var(--space-lg);
    border-top: 1px solid var(--line);
  }
  .sheet {
    margin: auto 0 0;
    width: 100%;
    max-width: 100%;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    max-height: 90dvh;
  }
  @media (min-width: 768px) {
    .sheet {
      margin: 0 0 0 auto;
      height: 100dvh;
      max-height: 100dvh;
      width: min(480px, 100%);
      border-radius: var(--radius-xl) 0 0 var(--radius-xl);
    }
  }
  .dialog[open] {
    animation: rise 160ms ease-out;
  }
  @keyframes rise {
    from {
      opacity: 0;
      translate: 0 12px;
    }
  }
</style>
