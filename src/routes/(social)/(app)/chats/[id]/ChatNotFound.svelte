<!-- Shown when a chat link doesn't match a chat the person is in. -->
<script lang="ts">
  import Button from '#lib/social/ui/Button.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
</script>

<EmptyState icon="chat" title="Chat not found" body="You may have left it, or been removed by an admin.">
  {#snippet action()}<Button href="/chats" variant="secondary">All chats</Button>{/snippet}
</EmptyState>
