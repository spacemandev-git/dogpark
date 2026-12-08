<!-- A whole-screen error with the reason and a way to try again. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  let { message, onretry }: { message: string; onretry?: () => void } = $props();
</script>

<stackLayout verticalAlignment="middle" padding={32}>
  <Icon name="warning" size={40} class="danger" />
  <label text="That did not load" class="h3 ink center" marginTop={12} accessibilityRole={AccessibilityRole.Header} />
  <label text={message} class="soft center" textWrap={true} marginTop={6} />
  {#if onretry}
    <Button text="Try again" variant="soft" ontap={onretry} marginTop={20} horizontalAlignment="center" />
  {/if}
</stackLayout>
