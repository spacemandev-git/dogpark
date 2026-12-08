<!--
  A search bar. Android's SearchView takes focus (and opens the keyboard) as soon as it is laid out,
  even on a hidden tab, so focus is cleared on load; it opens when the person taps it.
-->
<script lang="ts">
  import type { EventData, SearchBar } from '@nativescript/core';

  let { value, hint, onchange, onsubmit, ...rest }: {
    value: string;
    hint: string;
    onchange: (value: string) => void;
    onsubmit?: () => void;
    [key: string]: unknown;
  } = $props();

  function loaded(e: EventData) {
    if (__ANDROID__) {
      const view = (e.object as SearchBar).android as android.view.View | undefined;
      view?.clearFocus();
    }
  }
</script>

<searchBar {...rest} {hint} text={value} accessibilityLabel={hint} margin="0 12 8 12"
  ontextChange={(e: { value: string }) => onchange(e.value)} onsubmit={() => onsubmit?.()} onclear={() => onchange('')} onloaded={loaded} />
