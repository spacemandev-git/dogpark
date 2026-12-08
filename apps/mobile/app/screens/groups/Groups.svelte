<!--
  Groups tab: invites waiting for an answer, the person's groups, and search across listed groups.
  Search runs in the API over its cached group table, so results arrive as one list per query.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { GroupSummary } from '@dogpark/shared';
  import type { GroupsData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import SearchField from '../../ui/SearchField.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import GroupCard from '../../components/GroupCard.svelte';
  import { toastError } from '../../ui/toast.ts';

  let {
    source,
    onretry,
    onsearch,
    ongroup,
    oncreate,
    onrespond,
  }: {
    source: Source<GroupsData>;
    onretry: () => void;
    onsearch: (query: string) => Promise<GroupSummary[]>;
    ongroup: (did: string) => void;
    oncreate: () => void;
    onrespond: (groupDid: string, accept: boolean) => Promise<void>;
  } = $props();

  let query = $state('');
  let results = $state<GroupSummary[] | null>(null);
  let searching = $state(false);
  let searchError = $state('');
  let answered = $state<Record<string, 'accepted' | 'declined'>>({});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;

  function typed(value: string) {
    query = value;
    clearTimeout(timer);
    if (!value.trim()) {
      results = null;
      searchError = '';
      return;
    }
    timer = setTimeout(run, 300);
  }

  async function run() {
    const mine = ++latest;
    searching = true;
    searchError = '';
    try {
      const found = await onsearch(query);
      if (mine === latest) results = found;
    } catch (e) {
      if (mine === latest) searchError = e instanceof Error ? e.message : 'Search failed.';
    } finally {
      if (mine === latest) searching = false;
    }
  }

  async function respond(groupDid: string, accept: boolean) {
    try {
      await onrespond(groupDid, accept);
      answered = { ...answered, [groupDid]: accept ? 'accepted' : 'declined' };
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Groups" large={true} lead="none" actions={[{ icon: 'add', label: 'Create a group', ontap: oncreate }]}>
  {#snippet headerExtra()}
    <SearchField hint="Search groups by name or topic" value={query} onchange={(v) => typed(v)} onsubmit={run} />
  {/snippet}
  {#if query.trim()}
    <scrollView>
      <stackLayout paddingBottom={24}>
        {#if searchError}
          <InlineError text={searchError} margin="8 16" />
        {:else if searching && !results}
          <activityIndicator busy={true} margin={24} />
        {:else if results && results.length === 0}
          <EmptyState icon="search" title="No groups found" body={`Nothing matches “${query.trim()}”. Private and unlisted groups do not appear in search. You could start one.`}>
            <Button text="Create a group" ontap={oncreate} />
          </EmptyState>
        {:else if results}
          <label text={`${results.length} ${results.length === 1 ? 'group' : 'groups'}`} class="overline soft" margin="8 16" />
          {#each results as g (g.did)}
            <GroupCard group={g} onopen={() => ongroup(g.did)} />
          {/each}
        {/if}
      </stackLayout>
    </scrollView>
  {:else}
    <StateView state={$source} skeleton="list" {onretry}>
      {#snippet ready(d: GroupsData)}
        <scrollView>
          <stackLayout paddingBottom={24}>
            {#if d.invites.length}
              <Section title="Invites">
                {#each d.invites as inv (inv.invite.id)}
                  <stackLayout class="card" margin="0 16 8 16">
                    <gridLayout rows="auto" columns="auto, *" ontap={() => ongroup(inv.group.did)} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`${inv.invitedBy.displayName} invited you to ${inv.group.name}`}>
                      <Avatar col={0} name={inv.group.name} id={inv.group.did} src={inv.group.avatarUrl} size={44} square={true} />
                      <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                        <label text={inv.group.name} class="ink w-bold" />
                        <label text={`${inv.invitedBy.displayName} invited you`} class="caption soft" />
                      </stackLayout>
                    </gridLayout>
                    {#if inv.invite.message}<label text={`“${inv.invite.message}”`} class="soft" textWrap={true} marginTop={8} />{/if}
                    {#if answered[inv.group.did]}
                      <InlineError kind={answered[inv.group.did] === 'accepted' ? 'ok' : 'info'} text={answered[inv.group.did] === 'accepted' ? 'You joined. Welcome!' : 'Invite declined.'} marginTop={8} />
                    {:else}
                      <gridLayout rows="auto" columns="*, 8, *" marginTop={12}>
                        <Button col={0} text="Decline" variant="quiet" ontap={() => respond(inv.group.did, false)} />
                        <Button col={2} text="Join" ontap={() => respond(inv.group.did, true)} />
                      </gridLayout>
                    {/if}
                  </stackLayout>
                {/each}
              </Section>
            {/if}
            {#if d.pendingRequests.length}
              <Section title="Waiting for approval" marginTop={8}>
                {#each d.pendingRequests as r (r.request.id)}
                  <GroupCard group={r.group} status="Requested" onopen={() => ongroup(r.group.did)} />
                {/each}
              </Section>
            {/if}
            <Section title="Your groups" action="New group" onaction={oncreate} marginTop={8}>
              {#if d.mine.length === 0}
                <EmptyState icon="groups" title="You are not in any groups yet" body="Search above for dog groups near you, or start one for your park, your breed or your block." />
              {:else}
                {#each d.mine as g (g.did)}
                  <GroupCard group={g} onopen={() => ongroup(g.did)} />
                {/each}
              {/if}
            </Section>
          </stackLayout>
        </scrollView>
      {/snippet}
    </StateView>
  {/if}
</Screen>
