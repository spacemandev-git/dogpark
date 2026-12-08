<!--
  Someone's profile: picture, name, handle and bio; a button to message them (or edit your own);
  their public groups, the upcoming events they are going to, and their recent posts.
-->
<script lang="ts">
  import type { PersonData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import GroupCard from '../../components/GroupCard.svelte';
  import EventCard from '../../components/EventCard.svelte';
  import ProfilePostCard from '../../components/ProfilePostCard.svelte';
  import { toastError } from '../../ui/toast.ts';

  let { source, onretry, onmessage, ongroup, onevent, onpost, onperson, onlink, onsettings }: {
    source: Source<PersonData>;
    onretry: () => void;
    onmessage: (did: string) => Promise<void>;
    ongroup: (did: string) => void;
    onevent: (uri: string) => void;
    onpost: (uri: string) => void;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    onsettings: () => void;
  } = $props();

  let busy = $state(false);

  const nameOf = (d: PersonData) => d.user.displayName || d.user.handle;

  /** Events come only from groups the viewer is in too, so "none" means different things. */
  function noEvents(d: PersonData): string {
    if (d.isMe) return 'You are not going to any upcoming events.';
    if (!d.sharesGroup) return `You can see the events ${nameOf(d)} is going to only in groups you are both in, and you are not in any of their groups.`;
    return `${nameOf(d)} is not going to any upcoming events in the groups you share.`;
  }
</script>

<Screen title={$source.status === 'ready' ? nameOf($source.value) : 'Profile'} actions={[{ icon: 'refresh', label: 'Refresh', ontap: onretry }]}>
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: PersonData)}
      <scrollView>
        <stackLayout paddingBottom={32}>
          <stackLayout padding="8 16 16 16" horizontalAlignment="center">
            <Avatar name={nameOf(d)} id={d.user.did} src={d.user.avatarUrl} size={88} horizontalAlignment="center" />
            <label text={nameOf(d)} class="h2 ink center" textWrap={true} marginTop={12} />
            <label text={`@${d.user.handle}`} class="soft center" />
            {#if d.user.bio}<label text={d.user.bio} class="ink center" textWrap={true} marginTop={8} />{/if}
          </stackLayout>
          {#if d.isMe}
            <Button text="Edit your profile" variant="soft" margin="0 16" ontap={onsettings} />
          {:else if d.canMessage}
            <Button text="Message" busy={busy} margin="0 16" ontap={async () => { busy = true; try { await onmessage(d.user.did); } catch (e) { toastError(e); } finally { busy = false; } }} />
          {:else}
            <InlineError kind="info" text={`${nameOf(d)} has not set up encrypted chat yet, so you cannot message them.`} margin="0 16" />
          {/if}

          <Section title="Groups" marginTop={16}>
            {#if d.groups.length === 0}
              <label text={d.isMe ? 'You are not in any public groups.' : `${nameOf(d)} is not in any public groups.`} class="soft" textWrap={true} margin="0 16" />
            {:else}
              {#each d.groups as g (g.did)}
                <GroupCard group={g} onopen={() => ongroup(g.did)} />
              {/each}
            {/if}
          </Section>

          <Section title="Upcoming events" marginTop={16}>
            {#if d.events.length === 0}
              <label text={noEvents(d)} class="soft" textWrap={true} margin="0 16" />
            {:else}
              {#each d.events as e (e.event.uri)}
                <EventCard item={e} margin="0 16 8 16" onopen={() => onevent(e.event.uri)} />
              {/each}
            {/if}
          </Section>

          <Section title="Recent posts" marginTop={16}>
            {#if d.posts.length === 0}
              <label text={d.isMe ? 'You have not posted in a public group yet.' : `${nameOf(d)} has not posted in a public group yet.`} class="soft" textWrap={true} margin="0 16" />
            {:else}
              {#each d.posts as p (p.post.uri)}
                <ProfilePostCard item={p} onopen={() => onpost(p.post.uri)} ongroup={() => ongroup(p.group.did)} {onperson} {onlink} />
              {/each}
            {/if}
          </Section>
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
