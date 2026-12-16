<!--
  Renders a group page once its group is known: a loading shape while the handle resolves and the
  group loads, "not found" for a group that does not exist or that the viewer may not see, and the
  error otherwise. `children` gets the group's DID and view.

  For a group added from another deployment it also tells everything inside which client to use
  (`groupHome`, and where media comes from), keeps that home's client while the page is open, and
  shows, in the group's place only, when its home cannot be reached or wants its terms agreed again.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { RemoteGroup } from '@dogpark/shared';
  import { social } from '#lib/social/data/client.ts';
  import { holdHome, remoteClient, setGroupHome, setProfileHome } from '#lib/social/data/remote.svelte.ts';
  import { locationKit } from '#lib/social/data/location.ts';
  import { provideLocation } from '#lib/social/location.ts';
  import { setMediaContext } from '#lib/social/media.ts';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import { retry } from '#lib/social/data/retry.ts';
  import type { GroupView } from '#lib/social/types.ts';
  import GroupLoading from './GroupLoading.svelte';
  import GroupNotFound from './GroupNotFound.svelte';
  import GroupTermsAgain from './GroupTermsAgain.svelte';
  import GroupUnreachable from './GroupUnreachable.svelte';
  import { groupPage } from './data.svelte.ts';

  let { handle, children }: { handle: string; children: Snippet<[{ did: string; view: GroupView }]> } = $props();
  const page = $derived(groupPage(handle));
  const remote = $derived<RemoteGroup | null>(page.state === 'ready' ? page.remote : page.state === 'unreachable' || page.state === 'terms' ? page.group : null);
  const client = () => (remote ? remoteClient(remote.home) : social);

  setGroupHome({
    get remote() {
      return remote;
    },
    get client() {
      return client();
    },
  });
  setMediaContext({
    full: (id) => client().media.url(id),
    thumb: (id) => client().media.url(id, true),
    embedImage: (url) => client().media.embedImageUrl(url),
  });

  // A location goes to a group's home only when the person shares it there, by hand.
  provideLocation({ share: () => client().session.shareLocation(), here: () => locationKit.here() });

  $effect(() => {
    const home = remote?.home;
    if (home) return holdHome(home);
  });
  // Before the page's links are drawn, so a member's name leads to their profile at this home.
  $effect.pre(() => setProfileHome(remote?.home ?? null));
</script>

{#if page.state === 'ready'}
  {@render children({ did: page.did, view: page.view })}
{:else if page.state === 'loading'}
  <GroupLoading />
{:else if page.state === 'unreachable'}
  <GroupUnreachable group={page.group} />
{:else if page.state === 'terms'}
  <GroupTermsAgain group={page.group} />
{:else if page.state === 'error'}
  <InlineError message={page.message} onretry={retry} />
{:else}
  <GroupNotFound />
{/if}
