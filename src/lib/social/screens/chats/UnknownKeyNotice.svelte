<!--
  Shown in a group chat whose current key came from someone this device cannot place: they were not in
  the chat when it last had its key. Normally they added this person back; but the server says who is
  in a chat, so it could be an account of its own, and only the person can tell the two apart.
-->
<script lang="ts">
  import type { UserRow } from '@dogpark/index';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import { chatPath } from '../../paths.ts';

  interface Props {
    chatId: string;
    /** Who made the key. */
    from: UserRow;
    accepting?: boolean;
    error?: string | null;
    onaccept: () => void;
  }

  let { chatId, from, accepting = false, error = null, onaccept }: Props = $props();
</script>

<div class="notice">
  <Banner tone="warning" icon="key" title="{from.displayName} (@{from.handle}) gave this chat a new key.">
    They weren't in the chat when this device last had its key. If they added you back, that's expected. If you don't know them, ask the others
    before you use it: whoever made the key can read what you send here.
  </Banner>
  <div class="actions">
    <Button size="sm" variant="secondary" icon="groups" href={chatPath(chatId, 'members')}>See who's in the chat</Button>
    <Button size="sm" variant="primary" icon="check" loading={accepting} onclick={onaccept}>Use the new key</Button>
  </div>
  {#if error}<Banner tone="danger">{error}</Banner>{/if}
</div>

<style>
  .notice {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-sm) 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
  }
</style>
