<!--
  Draws a Loadable: a skeleton while loading, an inline error with a retry button, or the content.
  Screens decide what "empty" looks like inside `ready`, because it differs everywhere.
-->
<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import type { Loadable } from '../data/types.ts';
  import Skeleton from './Skeleton.svelte';
  import ErrorState from './ErrorState.svelte';

  let {
    state,
    skeleton = 'list',
    onretry,
    ready,
  }: {
    state: Loadable<T>;
    skeleton?: 'list' | 'feed' | 'detail' | 'chat';
    onretry?: () => void;
    ready: Snippet<[T]>;
  } = $props();
</script>

{#if state.status === 'loading'}
  <Skeleton kind={skeleton} />
{:else if state.status === 'error'}
  <ErrorState message={state.message} {onretry} />
{:else}
  {@render ready(state.value)}
{/if}
