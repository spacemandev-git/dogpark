<!-- A safety number to compare in person: with the other person of a direct chat, or with one member (`?with=<did>`) of a group chat. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { page } from '$app/state';
  import SafetyNumberScreen from '#lib/social/screens/chats/SafetyNumberScreen.svelte';
  import type { PageProps } from './$types';
  import ChatGate from '../../ChatGate.svelte';
  import { safetyData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
  const withDid = $derived(page.url.searchParams.get('with')?.startsWith('did:') ? page.url.searchParams.get('with') : null);
</script>

<svelte:head><title>{titled('Safety number')}</title></svelte:head>
{#key withDid}
  <ChatGate id={params.id}>
    {#snippet children(getChat)}
      {@const data = safetyData(params.id, withDid, getChat)}
      <SafetyNumberScreen chatId={params.id} title={getChat().title} isGroup={getChat().kind === 'group'} {...data} />
    {/snippet}
  </ChatGate>
{/key}
