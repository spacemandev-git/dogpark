<!-- An overflow menu: a labelled trigger and a list of actions, operable with arrow keys and Escape. -->
<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import IconButton from './IconButton.svelte';
  import type { MenuItem } from './types.ts';

  interface Props {
    label: string;
    items: readonly MenuItem[];
    icon?: IconName;
    align?: 'start' | 'end';
  }

  let { label, items, icon = 'more', align = 'end' }: Props = $props();
  const uid = $props.id();
  let open = $state(false);
  let root: HTMLDivElement | undefined = $state();
  let itemEls: HTMLButtonElement[] = $state([]);

  async function show(focusIndex = 0) {
    open = true;
    await tick();
    itemEls[focusIndex]?.focus();
  }

  function hide(refocus = true) {
    open = false;
    if (refocus) root?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus();
  }

  function choose(item: MenuItem) {
    hide();
    item.onselect();
  }

  function onkeydown(event: KeyboardEvent) {
    if (!open) return;
    const index = itemEls.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      hide();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      itemEls[(index + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      itemEls[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Tab') {
      hide(false);
    }
  }

  function onwindowclick(event: MouseEvent) {
    if (open && root && !root.contains(event.target as Node)) hide(false);
  }
</script>

<svelte:window onclick={onwindowclick} />

<div class="menu" bind:this={root} {onkeydown} role="presentation">
  <IconButton
    {icon}
    {label}
    size={40}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-controls="{uid}-menu"
    onclick={() => (open ? hide() : show())}
    onkeydown={(e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' && !open) {
        e.preventDefault();
        show();
      }
    }}
  />
  {#if open}
    <div class={['list', align]} role="menu" id="{uid}-menu" aria-label={label}>
      {#each items as item, i (item.label)}
        <button bind:this={itemEls[i]} type="button" role="menuitem" class={{ danger: item.danger }} tabindex="-1" onclick={() => choose(item)}>
          {#if item.icon}<Icon name={item.icon} size={18} />{/if}
          {item.label}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .menu {
    position: relative;
    display: inline-block;
  }
  .list {
    position: absolute;
    top: calc(100% + 4px);
    z-index: 30;
    min-width: 200px;
    padding: var(--space-xs);
    border-radius: var(--radius-md);
    border: 1px solid var(--control-line);
    background: var(--surface);
    display: flex;
    flex-direction: column;
  }
  .end {
    right: 0;
  }
  .start {
    left: 0;
  }
  button {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
    padding: 0 var(--space-md);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    text-align: left;
    font-weight: var(--weight-semibold);
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover,
  button:focus-visible {
    background: var(--surface-alt);
  }
  .danger {
    color: var(--danger);
  }
</style>
