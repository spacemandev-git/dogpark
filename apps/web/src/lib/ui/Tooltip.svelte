<!-- A short hint shown on hover and keyboard focus. The trigger snippet receives the describedby id. -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    text: string;
    children: Snippet<[{ describedby: string }]>;
  }

  let { text, children }: Props = $props();
  const id = $props.id();
  let visible = $state(false);
</script>

<span
  class="tip-wrap"
  role="presentation"
  onmouseenter={() => (visible = true)}
  onmouseleave={() => (visible = false)}
  onfocusin={() => (visible = true)}
  onfocusout={() => (visible = false)}
  onkeydown={(e) => e.key === 'Escape' && (visible = false)}
>
  {@render children({ describedby: id })}
  <span {id} role="tooltip" class={['tip', { visible }]}>{text}</span>
</span>

<style>
  .tip-wrap {
    position: relative;
    display: inline-flex;
  }
  .tip {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    translate: -50% 0;
    z-index: 40;
    width: max-content;
    max-width: 240px;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--ink);
    color: var(--bg);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    line-height: 1.35;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  .tip.visible {
    opacity: 1;
  }
</style>
