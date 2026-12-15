<!-- Shown when a /g/ address doesn't match a group the person can see. -->
<script lang="ts">
  import Button from '#lib/social/ui/Button.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
</script>

<EmptyState icon="groups" title="Group not found" body="This group doesn't exist, was deleted, or is private and you aren't a member.">
  {#snippet action()}<Button href="/groups" variant="secondary">Find groups</Button>{/snippet}
</EmptyState>
