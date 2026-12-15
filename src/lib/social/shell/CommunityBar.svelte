<!--
  The header of the pages on a community's host that are not the app itself (signing in, errors,
  offline): the community's icon and name and nothing else, so they never look like another site.
-->
<script lang="ts">
  import { browser } from '$app/env';
  import { theme } from '../theme/preference.svelte.ts';
  import { SOCIAL_ROOT } from '../theme/tokens.ts';
  import type { CommunitySiteView } from '../site.ts';
  import CommunityMark from './CommunityMark.svelte';

  let { site, href = '/home' }: { site: CommunitySiteView; href?: string } = $props();
</script>

<header class={[SOCIAL_ROOT, 'bar']} data-theme={browser ? theme.resolved : undefined}>
  <CommunityMark {site} {href} />
</header>

<style>
  .bar {
    display: flex;
    align-items: center;
    min-height: 60px;
    padding: 8px max(16px, env(safe-area-inset-left));
    background: var(--surface);
    border-bottom: 1px solid var(--line);
    font-family: var(--font);
  }
</style>
