<!-- Asks before a destructive action, naming exactly what will happen. -->
<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';

  interface Props {
    open?: boolean;
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    onconfirm: () => void;
  }

  let { open = $bindable(false), title, body, confirmLabel, danger = true, onconfirm }: Props = $props();
</script>

<Modal bind:open {title} size="sm">
  <p>{body}</p>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
    <Button
      variant={danger ? 'danger' : 'primary'}
      onclick={() => {
        open = false;
        onconfirm();
      }}>{confirmLabel}</Button
    >
  {/snippet}
</Modal>
