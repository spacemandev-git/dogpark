<!--
  Development sign-in: against an API running with DEV_AUTH=1, signs in as a made-up account with
  any handle, since real atproto sign-in needs a PDS. The welcome page imports this only when
  `import.meta.env.DEV` is true, so a production build does not contain it.
-->
<script lang="ts">
  import { dp } from '#lib/data/client.ts';
  import { messageOf } from '#lib/errors.ts';
  import Button from '#lib/ui/Button.svelte';
  import TextField from '#lib/ui/TextField.svelte';

  let handle = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
</script>

<form
  class="dev"
  onsubmit={async (e) => {
    e.preventDefault();
    if (!handle.trim()) return;
    busy = true;
    error = null;
    try {
      await dp.session.signInDev(handle.trim());
    } catch (err) {
      error = messageOf(err);
    } finally {
      busy = false;
    }
  }}
>
  <TextField label="Development sign-in" bind:value={handle} placeholder="alice.test" autocapitalize="off" spellcheck={false} {error} hint="Only in development, against an API with DEV_AUTH=1. Signs in as a made-up account." />
  <Button type="submit" variant="secondary" loading={busy} disabled={!handle.trim()}>Sign in for development</Button>
</form>

<style>
  .dev {
    margin-top: var(--space-xl);
    padding: var(--space-lg);
    border: 1px dashed var(--control-line);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    max-width: 420px;
  }
</style>
