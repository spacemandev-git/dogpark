<!-- Invite people by handle or name, and see or cancel invites that have not been answered. -->
<script lang="ts">
  import type { UserSummary } from '@dogpark/shared';
  import type { GroupAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import SearchField from '../../ui/SearchField.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { toast, toastError } from '../../ui/toast.ts';
  import { agoPhrase } from '../../lib/format.ts';

  let {
    source,
    onretry,
    onsearch,
    oninvite,
    oncancel,
  }: {
    source: Source<GroupAdminData>;
    onretry: () => void;
    onsearch: (q: string) => Promise<UserSummary[]>;
    oninvite: (did: string) => Promise<void>;
    oncancel: (did: string) => Promise<void>;
  } = $props();

  let query = $state('');
  let found = $state<UserSummary[]>([]);
  let invited = $state<UserSummary[]>([]);
  let cancelled = $state<string[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function typed(v: string) {
    query = v;
    clearTimeout(timer);
    if (v.trim().length < 2) {
      found = [];
      return;
    }
    timer = setTimeout(async () => {
      try {
        found = await onsearch(v);
      } catch {
        found = [];
      }
    }, 250);
  }

  async function invite(u: UserSummary) {
    try {
      await oninvite(u.did);
      invited = [u, ...invited];
      query = '';
      found = [];
      toast(`Invited ${u.displayName}`);
    } catch (e) {
      toastError(e);
    }
  }

  async function cancel(did: string) {
    try {
      await oncancel(did);
      cancelled = [...cancelled, did];
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Invites">
  {#snippet headerExtra()}
    <SearchField hint="Invite by name or handle" value={query} onchange={(v) => typed(v)} />
  {/snippet}
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {@const pending = [...invited.map((user) => ({ user, at: Date.now() })), ...d.invites.map((i) => ({ user: i.user, at: i.invite.createdAt }))].filter((x) => !cancelled.includes(x.user.did))}
      <scrollView>
        <stackLayout paddingBottom={24}>
          {#if found.length}
            <Section title="People">
              {#each found as u (u.did)}
                <gridLayout rows="auto" columns="auto, *, auto" class="row">
                  <Avatar col={0} name={u.displayName} id={u.did} src={u.avatarUrl} />
                  <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                    <label text={u.displayName} class="ink w-bold" />
                    <label text={`@${u.handle}`} class="caption soft" />
                  </stackLayout>
                  <Button col={2} text="Invite" size="sm" variant="soft" ontap={() => invite(u)} />
                </gridLayout>
              {/each}
            </Section>
          {:else if query.trim().length >= 2}
            <label text="No one found. People need a Dog Park or Bluesky account to be invited." class="caption soft" textWrap={true} margin="8 16" />
          {/if}
          <Section title="Waiting for an answer" marginTop={8}>
            {#if pending.length === 0}
              <EmptyState icon="mail" title="No pending invites" body="Search above to invite someone. They get a notification and can accept from their Groups tab." />
            {:else}
              {#each pending as p (p.user.did)}
                <gridLayout rows="auto" columns="auto, *, auto" class="row">
                  <Avatar col={0} name={p.user.displayName} id={p.user.did} src={p.user.avatarUrl} />
                  <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                    <label text={p.user.displayName} class="ink w-bold" />
                    <label text={`Invited ${agoPhrase(p.at)}`} class="caption soft" />
                  </stackLayout>
                  <Button col={2} text="Cancel" size="sm" variant="quiet" ontap={() => cancel(p.user.did)} />
                </gridLayout>
              {/each}
            {/if}
          </Section>
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
