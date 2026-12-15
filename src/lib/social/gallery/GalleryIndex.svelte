<!-- The gallery's front page: every screen and component sheet, with a link to each of its states. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import Logo from '../components/Logo.svelte';
  import { AREAS, ENTRIES } from './entries.ts';

  const total = ENTRIES.reduce((n, e) => n + e.states.length, 0);
</script>

<svelte:head><title>{titled('Gallery')}</title></svelte:head>

<main id="main" class="index">
  <header>
    <Logo size={40} wordmark />
    <h1 class="page-title">Screen gallery</h1>
    <p class="muted">Every screen and state, from sample data. {ENTRIES.length} entries, {total} states. Only in development builds.</p>
  </header>
  {#each AREAS as area (area.id)}
    <section aria-labelledby="area-{area.id}">
      <h2 id="area-{area.id}" class="section-title">{area.title}</h2>
      <ul class="entries">
        {#each ENTRIES.filter((e) => e.area === area.id) as entry (entry.id)}
          <li>
            <a class="entry" href="/dev/gallery/{entry.id}">{entry.title}</a>
            <ul class="states">
              {#each entry.states as s (s)}<li><a href="/dev/gallery/{entry.id}?state={s}">{s}</a></li>{/each}
            </ul>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</main>

<style>
  .index {
    max-width: 960px;
    margin: 0 auto;
    padding: var(--space-xxl) var(--space-lg) var(--space-xxxl);
    display: flex;
    flex-direction: column;
    gap: var(--space-xl);
  }
  header {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .entries {
    list-style: none;
    padding: 0;
    margin: var(--space-md) 0 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
    gap: var(--space-md);
  }
  .entries > li {
    background: var(--surface);
    border-radius: var(--radius-lg);
    padding: var(--space-lg);
  }
  .entry {
    font-weight: var(--weight-bold);
    color: var(--ink);
  }
  .states {
    list-style: none;
    padding: 0;
    margin: var(--space-sm) 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-sm);
    font-size: var(--text-sm);
  }
</style>
