<!-- One encrypted chat. -->
<script lang="ts">
  import type { PageProps } from './$types';
  import ChatGate from '../ChatGate.svelte';
  import ChatPage from './ChatPage.svelte';

  let { params }: PageProps = $props();
</script>

<ChatGate id={params.id}>
  {#snippet children(getChat)}
    <ChatPage id={params.id} {getChat} />
  {/snippet}
</ChatGate>
