<!-- Loading placeholders shaped like what is coming. Announced once as "Loading". -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  let { kind = 'list' }: { kind?: 'list' | 'feed' | 'detail' | 'chat' } = $props();
  const rows = $derived(kind === 'detail' ? 1 : 5);
</script>

<stackLayout padding={16} accessible={true} accessibilityLabel="Loading" accessibilityRole={AccessibilityRole.ProgressBar}>
  {#if kind === 'detail'}
    <stackLayout class="skel" height={160} marginBottom={16} borderRadius={20} />
    <stackLayout class="skel" height={24} width="70%" horizontalAlignment="left" marginBottom={10} />
    <stackLayout class="skel" height={16} width="45%" horizontalAlignment="left" marginBottom={24} />
    {#each [1, 2, 3, 4] as i (i)}
      <stackLayout class="skel" height={14} width={i % 2 ? '100%' : '85%'} horizontalAlignment="left" marginBottom={10} />
    {/each}
  {:else}
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <gridLayout rows="auto" columns="auto, *" marginBottom={kind === 'feed' ? 24 : 16}>
        <stackLayout col={0} class="skel" width={40} height={40} borderRadius={20} verticalAlignment="top" />
        <stackLayout col={1} marginLeft={12}>
          <stackLayout class="skel" height={14} width="40%" horizontalAlignment="left" marginBottom={8} />
          <stackLayout class="skel" height={12} width={kind === 'chat' ? `${50 + ((i * 17) % 40)}%` : '90%'} horizontalAlignment="left" marginBottom={6} />
          {#if kind === 'feed'}
            <stackLayout class="skel" height={12} width="75%" horizontalAlignment="left" marginBottom={6} />
            <stackLayout class="skel" height={120} marginTop={6} />
          {/if}
        </stackLayout>
      </gridLayout>
    {/each}
  {/if}
</stackLayout>
