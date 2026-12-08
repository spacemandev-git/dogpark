<!-- Renders the toast queue over the current screen. Announced to screen readers as it appears. -->
<script lang="ts">
  import { AccessibilityLiveRegion } from '@nativescript/core';
  import { toasts } from './toast.ts';
  import { fade } from '@nativescript-community/svelte-native/transitions';
  let { ...rest }: Record<string, unknown> = $props();
</script>

<stackLayout verticalAlignment="bottom" padding={16} isPassThroughParentEnabled={true} {...rest}>
  {#each $toasts as t (t.id)}
    <gridLayout rows="auto" columns="*, auto" class="toast {t.kind === 'error' ? 'error' : ''}" marginTop={8} {@attach fade({ duration: 180 })} accessible={true} accessibilityLiveRegion={AccessibilityLiveRegion.Assertive} accessibilityLabel={t.text}>
      <label col={0} text={t.text} textWrap={true} verticalAlignment="middle" class={t.kind === 'error' ? '' : ''} />
      {#if t.action}
        <button col={1} class="btn btn-sm btn-ghost" text={t.action.label} ontap={t.action.ontap} />
      {/if}
    </gridLayout>
  {/each}
</stackLayout>
