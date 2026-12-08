<!-- Someone's profile: name, handle, bio, groups in common, and a button to message them. -->
<script lang="ts">
  import type { PersonData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import GroupCard from '../../components/GroupCard.svelte';
  import { toastError } from '../../ui/toast.ts';

  let { source, onretry, onmessage, ongroup, onsettings }: {
    source: Source<PersonData>;
    onretry: () => void;
    onmessage: (did: string) => Promise<void>;
    ongroup: (did: string) => void;
    onsettings: () => void;
  } = $props();

  let busy = $state(false);
</script>

<Screen title={$source.status === 'ready' ? $source.value.user.displayName : 'Profile'}>
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: PersonData)}
      <scrollView>
        <stackLayout paddingBottom={32}>
          <stackLayout padding="8 16 16 16" horizontalAlignment="center">
            <Avatar name={d.user.displayName} id={d.user.did} src={d.user.avatarUrl} size={88} horizontalAlignment="center" />
            <label text={d.user.displayName} class="h2 ink center" textWrap={true} marginTop={12} />
            <label text={`@${d.user.handle}`} class="soft center" />
            {#if d.user.bio}<label text={d.user.bio} class="ink center" textWrap={true} marginTop={8} />{/if}
          </stackLayout>
          {#if d.isMe}
            <Button text="Edit your profile" variant="soft" margin="0 16" ontap={onsettings} />
          {:else if d.canMessage}
            <Button text="Message" busy={busy} margin="0 16" ontap={async () => { busy = true; try { await onmessage(d.user.did); } catch (e) { toastError(e); } finally { busy = false; } }} />
          {:else}
            <InlineError kind="info" text={`${d.user.displayName} has not set up encrypted chat yet, so you cannot message them.`} margin="0 16" />
          {/if}
          {#if d.sharedGroups.length}
            <Section title={d.isMe ? 'Your groups' : 'Groups in common'} marginTop={16}>
              {#each d.sharedGroups as g (g.did)}
                <GroupCard group={g} onopen={() => ongroup(g.did)} />
              {/each}
            </Section>
          {/if}
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
