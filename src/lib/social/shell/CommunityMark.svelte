<!--
  The community's icon and name, linking to its app's front page: the top of every page on a
  community's host. The icon is the host's own (`/icons/192.png`), drawn from the community's
  picture or initials, so it is the same picture the installed app has.
-->
<script lang="ts">
  import { iconUrl, type CommunitySiteView } from '../site.ts';

  let { site, href = '/home', compact = false }: { site: CommunitySiteView; href?: string; compact?: boolean } = $props();
</script>

<a class={['mark', { compact }]} {href}>
  <img src={iconUrl(site.iconTag)} alt="" width="32" height="32" />
  <span class="name">{site.name}</span>
</a>

<style>
  .mark {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm, 8px);
    min-height: 44px;
    min-width: 0;
    padding-right: var(--space-sm, 8px);
    color: var(--ink);
    text-decoration: none;
    font-weight: var(--weight-bold, 700);
    font-size: var(--text-lg, 1.125rem);
    border-radius: var(--radius-md, 10px);
  }
  .mark:hover {
    color: var(--ink);
  }
  img {
    width: 32px;
    height: 32px;
    flex: none;
    border-radius: var(--radius-md, 10px);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .compact .name {
    font-size: var(--text-md, 1rem);
  }
</style>
