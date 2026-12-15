<!-- Edit or cancel an event. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { goto } from '$app/navigation';
  import EventEditorScreen from '#lib/social/screens/events/EventEditorScreen.svelte';
  import NoPermission from '#lib/social/screens/admin/NoPermission.svelte';
  import { act } from '#lib/social/data/act.ts';
  import { social } from '#lib/social/data/client.ts';
  import { eventPath } from '#lib/social/paths.ts';
  import EventMissing from '../EventMissing.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { eventAdminData, eventEditor, eventInput } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('Edit event')}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.rkey}`}
      {@const data = eventAdminData(did, () => view, params.rkey)}
      {#if !data.event}
        <EventMissing status={data.status} />
      {:else if !data.isEventAdmin}
        <NoPermission power="manageEvents" />
      {:else}
        {@const uri = data.event.uri}
        {@const back = eventPath(view.group.handle, uri)}
        {@const editor = eventEditor(async (draft) => {
          await social.events.edit(uri, await eventInput(draft));
          await goto(back);
        })}
        <!-- Keyed on the URI only, so live updates to the event do not reset the form being edited. -->
        <EventEditorScreen
          groups={[view.group]}
          event={data.event}
          backHref={back}
          saving={editor.saving}
          error={editor.error}
          onsave={editor.onsave}
          oncancelevent={() => {
            void act(async () => (await social.events.cancel(uri), true), 'The event is canceled. Attendees will see it marked as canceled.').then((done) => {
              if (done) void goto(back);
            });
          }}
        />
      {/if}
    {/key}
  {/snippet}
</GroupGate>
