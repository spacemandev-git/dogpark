<!-- A labelled determinate progress bar (0 to 1). -->
<script lang="ts">
  interface Props {
    value: number;
    label: string;
  }

  let { value, label }: Props = $props();
  const pct = $derived(Math.round(Math.min(1, Math.max(0, value)) * 100));
</script>

<div class="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
  <span style:width="{pct}%"></span>
</div>

<style>
  .bar {
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--surface-alt);
    overflow: hidden;
  }
  span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--primary-strong);
    transition: width 200ms ease;
  }
</style>
