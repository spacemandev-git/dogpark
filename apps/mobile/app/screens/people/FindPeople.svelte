<!--
  Find people: search everyone on Dog Park by handle or name, and open a profile. Each search is one
  API call, sent once typing pauses; an answer to an older query is dropped.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { UserSummary } from '@dogpark/shared';
  import Screen from '../../ui/Screen.svelte';
  import SearchField from '../../ui/SearchField.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';

  let { onsearch, onperson }: {
    onsearch: (query: string) => Promise<UserSummary[]>;
    onperson: (did: string) => void;
  } = $props();

  let query = $state('');
  let results = $state<UserSummary[] | null>(null);
  let searching = $state(false);
  let searchError = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;

  function typed(value: string) {
    query = value;
    clearTimeout(timer);
    if (!value.trim().replace(/^@/, '')) {
      ++latest;
      results = null;
      searching = false;
      searchError = '';
      return;
    }
    timer = setTimeout(run, 300);
  }

  async function run() {
    clearTimeout(timer);
    if (!query.trim().replace(/^@/, '')) return;
    const mine = ++latest;
    searching = true;
    searchError = '';
    try {
      const found = await onsearch(query);
      if (mine === latest) results = found;
    } catch (e) {
      if (mine === latest) searchError = e instanceof Error ? e.message : 'Search failed. Try again.';
    } finally {
      if (mine === latest) searching = false;
    }
  }
</script>

<Screen title="Find people">
  {#snippet headerExtra()}
    <SearchField hint="Search by name or @handle" value={query} onchange={(v) => typed(v)} onsubmit={run} />
  {/snippet}
  {#if !query.trim().replace(/^@/, '')}
    <EmptyState icon="person" title="Look someone up" body="Type a name or a handle to find people on Dog Park and see their profile: their public groups, the events they are going to and what they post." />
  {:else}
    <scrollView>
      <stackLayout paddingBottom={24}>
        {#if searchError}
          <InlineError text={searchError} margin="8 16" />
        {:else if searching && !results}
          <activityIndicator busy={true} margin={24} />
        {:else if results && results.length === 0}
          <EmptyState icon="search" title="No one found" body={`No one’s name or handle matches “${query.trim()}”.`} />
        {:else if results}
          {#each results as u (u.did)}
            <gridLayout rows="auto" columns="auto, *, auto" class="row" accessible={true} accessibilityRole={AccessibilityRole.Button}
              accessibilityLabel={`${u.displayName || u.handle}, @${u.handle}`} ontap={() => onperson(u.did)}>
              <Avatar col={0} name={u.displayName || u.handle} id={u.did} src={u.avatarUrl} size={44} />
              <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                <label text={u.displayName || u.handle} class="ink w-bold" />
                <label text={`@${u.handle}`} class="caption soft" />
              </stackLayout>
              <Icon col={2} name="chevronRight" class="faint" verticalAlignment="middle" />
            </gridLayout>
          {/each}
        {/if}
      </stackLayout>
    </scrollView>
  {/if}
</Screen>
