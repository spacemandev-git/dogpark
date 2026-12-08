<!-- The moderation queue for holders of `moderate`: reported posts, comments, messages and members. -->
<script lang="ts">
  import { hasPower, type ModSubject } from '@dogpark/shared';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import Tag from '../../ui/Tag.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import { plural, relativeTime } from '../../format.ts';
  import type { GroupView, LoadStatus } from '../../types.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    subjects: readonly ModSubject[];
    status: LoadStatus;
    now?: number;
    onhide: (subject: string, hidden: boolean) => void;
    onresolve: (subject: string) => void;
    onremovemember: (did: string) => void;
    onretry: () => void;
  }

  let { view, subjects, status, now, onhide, onresolve, onremovemember, onretry }: Props = $props();
  let which = $state<'open' | 'resolved'>('open');
  let removing = $state<ModSubject | null>(null);
  let removeOpen = $state(false);
  const open = $derived(subjects.filter((s) => s.status === 'open'));
  const list = $derived(subjects.filter((s) => s.status === which).sort((a, b) => b.updatedAt - a.updatedAt));
  const isMemberReport = (s: ModSubject) => s.subject.startsWith('did:');
</script>

{#if !hasPower(view.powers, 'moderate')}
  <NoPermission power="moderate" />
{:else}
  <div class="stack">
    <Tabs label="Report status" items={[{ id: 'open', label: 'Open', count: open.length }, { id: 'resolved', label: 'Resolved' }]} active={which} onselect={(id) => (which = id as 'open' | 'resolved')} />
    <div id="tabpanel-{which}" role="tabpanel" class="stack" style:--gap="var(--space-sm)">
      {#if status === 'loading'}
        {#each { length: 3 }, i (i)}<Skeleton height="140px" radius="var(--radius-lg)" />{/each}
      {:else if status === 'error'}
        <InlineError message="The moderation queue could not be loaded." {onretry} />
      {:else if list.length === 0}
        <EmptyState icon="shield" title={which === 'open' ? 'Nothing to review' : 'Nothing resolved yet'} body={which === 'open' ? 'When members report something, it shows up here.' : undefined} />
      {:else}
        <ul class="stack" role="list" style:--gap="var(--space-sm)">
          {#each list as s (s.subject)}
            <li class="item">
              <div class="head">
                {#if s.author}<Avatar name={s.author.displayName} seed={s.author.did} src={s.author.avatarUrl} size={36} />{/if}
                <div class="who">
                  <strong>{isMemberReport(s) ? `Member: ${s.author?.displayName ?? 'Someone'}` : (s.author?.displayName ?? 'Someone')}</strong>
                  <span class="muted small">{plural(s.reportCount, 'report')} · {relativeTime(s.updatedAt, now)}</span>
                </div>
                {#if s.hidden}<Tag tone="warning" icon="hide">Hidden</Tag>{/if}
              </div>
              {#if s.excerpt}<blockquote>{s.excerpt}</blockquote>{/if}
              <div class="row actions">
                {#if !isMemberReport(s)}
                  <Button size="sm" icon={s.hidden ? 'show' : 'hide'} onclick={() => onhide(s.subject, !s.hidden)}>{s.hidden ? 'Show again' : 'Hide'}</Button>
                {/if}
                {#if s.author}
                  <Button
                    size="sm"
                    variant="danger"
                    icon="userMinus"
                    onclick={() => {
                      removing = s;
                      removeOpen = true;
                    }}>Remove member</Button
                  >
                {/if}
                {#if s.status === 'open'}<Button size="sm" variant="primary" icon="check" onclick={() => onresolve(s.subject)}>Mark resolved</Button>{/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
  <ConfirmDialog
    bind:open={removeOpen}
    title="Remove {removing?.author?.displayName ?? 'this member'}?"
    body="They lose access to the group. Their earlier posts stay unless you hide them."
    confirmLabel="Remove member"
    onconfirm={() => removing?.author && onremovemember(removing.author.did)}
  />
{/if}

<style>
  .item {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .head {
    display: flex;
    gap: var(--space-md);
    align-items: center;
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  blockquote {
    padding: var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
    border-left: 3px solid var(--control-line);
  }
  .actions {
    justify-content: flex-end;
  }
</style>
