<!-- Renders the toast queue in a polite live region, bottom-centre, above the tab bar on phones. -->
<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { toasts } from './toast.svelte.ts';

  const ICON = { info: 'info', success: 'checkCircle', warning: 'alert', danger: 'xCircle' } as const;
</script>

<div class="toaster" role="status" aria-live="polite">
  {#each toasts.items as toast (toast.id)}
    <div class={['toast', toast.tone]}>
      <Icon name={ICON[toast.tone]} />
      <span>{toast.message}</span>
      <button type="button" aria-label="Dismiss" onclick={() => toasts.dismiss(toast.id)}><Icon name="close" size={18} /></button>
    </div>
  {/each}
</div>

<style>
  .toaster {
    position: fixed;
    left: 50%;
    translate: -50% 0;
    bottom: calc(88px + env(safe-area-inset-bottom));
    z-index: 60;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    width: min(100% - 32px, 440px);
    pointer-events: none;
  }
  @media (min-width: 900px) {
    .toaster {
      bottom: var(--space-xl);
    }
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-sm) var(--space-sm) var(--space-lg);
    border-radius: var(--radius-md);
    background: var(--ink);
    color: var(--bg);
    font-weight: var(--weight-semibold);
    animation: pop 160ms ease-out;
  }
  .toast span {
    flex: 1;
  }
  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  @keyframes pop {
    from {
      opacity: 0;
      translate: 0 8px;
    }
  }
</style>
