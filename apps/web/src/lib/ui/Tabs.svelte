<!--
  Tabs. With `href` on items they are navigation links (aria-current); otherwise an ARIA tablist with
  arrow-key focus movement that controls panels `tabpanel-<id>`.
-->
<script lang="ts">
  interface Item {
    id: string;
    label: string;
    href?: string;
    count?: number;
  }

  interface Props {
    items: readonly Item[];
    active: string;
    label: string;
    onselect?: (id: string) => void;
  }

  let { items, active, label, onselect }: Props = $props();
  const uid = $props.id();
  const isNav = $derived(items.every((i) => i.href));
  let buttons: HTMLButtonElement[] = $state([]);

  function onkeydown(event: KeyboardEvent, index: number) {
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next]?.focus();
    onselect?.(items[next]!.id);
  }
</script>

{#if isNav}
  <nav class="tabs" aria-label={label}>
    {#each items as item (item.id)}
      <a href={item.href} class="tab" aria-current={item.id === active ? 'page' : undefined}>
        {item.label}
        {#if item.count}<span class="count">{item.count}</span>{/if}
      </a>
    {/each}
  </nav>
{:else}
  <div class="tabs" role="tablist" aria-label={label}>
    {#each items as item, i (item.id)}
      <button
        bind:this={buttons[i]}
        type="button"
        role="tab"
        id="{uid}-tab-{item.id}"
        class="tab"
        aria-selected={item.id === active}
        aria-controls="tabpanel-{item.id}"
        tabindex={item.id === active ? 0 : -1}
        onclick={() => onselect?.(item.id)}
        onkeydown={(e) => onkeydown(e, i)}
      >
        {item.label}
        {#if item.count}<span class="count">{item.count}</span>{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .tabs {
    display: flex;
    gap: var(--space-xs);
    overflow-x: auto;
    scrollbar-width: none;
    padding: 4px;
    margin: -4px;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    min-height: 44px;
    padding: 0 var(--space-lg);
    border-radius: var(--radius-pill);
    border: 0;
    background: transparent;
    color: var(--ink-soft);
    font-weight: var(--weight-bold);
    text-decoration: none;
    cursor: pointer;
  }
  .tab:hover {
    background: var(--surface-alt);
    color: var(--ink);
  }
  .tab[aria-current='page'],
  .tab[aria-selected='true'] {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .tab:focus-visible {
    border-radius: var(--radius-pill);
  }
  .count {
    min-width: 22px;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-xs);
    text-align: center;
  }
</style>
