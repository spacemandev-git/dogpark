<!--
  Attachments being added to a post, comment or message: a thumbnail or file chip each, with upload
  progress, a "compressing" note for large files, an error, and a remove button.
-->
<script lang="ts">
  import { formatBytes } from '@dogpark/shared';
  import type { Attachment } from '../lib/uploads.ts';
  import Icon from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import ProgressBar from '../ui/ProgressBar.svelte';
  let { items, onremove, ...rest }: { items: Attachment[]; onremove: (key: string) => void; [key: string]: unknown } = $props();
</script>

{#if items.length}
  <scrollView {...rest} orientation="horizontal" scrollBarIndicatorVisible={false}>
    <stackLayout orientation="horizontal" paddingLeft={8} paddingRight={8}>
      {#each items as a (a.key)}
        <gridLayout width={112} rows="88, auto, auto" marginRight={8} accessible={true} accessibilityLabel={`${a.file.name}, ${a.error ? a.error : a.media ? 'ready' : a.local ? 'encrypted when sent' : a.progress.compressing ? 'compressing' : `${Math.round(a.progress.fraction * 100)} percent uploaded`}`}>
          <gridLayout row={0} class="surface-alt" borderRadius={14}>
            {#if a.file.previewPath}
              <image src={a.file.previewPath} stretch="aspectFill" borderRadius={14} />
            {:else}
              <Icon name="file" size={30} class="soft" />
            {/if}
            <IconButton name="close" label={`Remove ${a.file.name}`} horizontalAlignment="right" verticalAlignment="top" ontap={() => onremove(a.key)} />
          </gridLayout>
          <label row={1} text={a.file.name} class="caption ink" marginTop={4} />
          {#if a.error}
            <label row={2} text={a.error} class="caption danger" textWrap={true} />
          {:else if a.media}
            <label row={2} text={`Ready · ${formatBytes(a.media.size)}`} class="caption success" />
          {:else if a.local}
            <label row={2} text={`Encrypted when sent · ${formatBytes(a.file.size)}`} class="caption soft" textWrap={true} />
          {:else if a.progress.compressing}
            <label row={2} text="Compressing to fit 25 MB…" class="caption warning" textWrap={true} />
          {:else if a.progress.fraction >= 1}
            <label row={2} text="Processing…" class="caption soft" />
          {:else}
            <stackLayout row={2}>
              <!-- Android's HTTP stack reports no byte progress, so 0 means "on its way", not stuck. -->
              <ProgressBar value={a.progress.fraction} label={`Uploading ${a.file.name}`} marginTop={6} />
              {#if a.progress.fraction === 0}<label text="Uploading…" class="caption soft" marginTop={2} />{/if}
            </stackLayout>
          {/if}
        </gridLayout>
      {/each}
    </stackLayout>
  </scrollView>
{/if}
