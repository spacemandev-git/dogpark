<!-- Waiting join requests, for holders of `manageMembers`: who is asking, what they said, approve or decline. -->
<script lang="ts">
  import { hasPower, type JoinRequestInfo } from '@dogpark/shared';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import { fullDateTime, relativeTime } from '../../format.ts';
  import type { GroupView, LoadStatus } from '../../types.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    requests: readonly JoinRequestInfo[];
    status: LoadStatus;
    /** DIDs with a decision in flight. */
    deciding?: readonly string[];
    now?: number;
    ondecide: (memberDid: string, approve: boolean) => void;
    onretry: () => void;
  }

  let { view, requests, status, deciding = [], now, ondecide, onretry }: Props = $props();
</script>

{#if !hasPower(view.powers, 'manageMembers')}
  <NoPermission power="manageMembers" />
{:else if status === 'loading'}
  <div class="stack" aria-busy="true">{#each { length: 3 }, i (i)}<Skeleton height="120px" radius="var(--radius-lg)" />{/each}</div>
{:else if status === 'error'}
  <InlineError message="Join requests could not be loaded." {onretry} />
{:else if requests.length === 0}
  <EmptyState icon="inbox" title="No one is waiting" body="New requests to join show up here, and admins get a notification." />
{:else}
  <ul class="stack" role="list" style:--gap="var(--space-sm)">
    {#each requests as req (req.member.did)}
      {@const busy = deciding.includes(req.member.did)}
      <li class="req">
        <div class="who">
          <Avatar name={req.member.displayName} seed={req.member.did} src={req.member.avatarUrl} size={48} />
          <div class="names">
            <strong>{req.member.displayName}</strong>
            <span class="muted small">@{req.member.handle} · <time title={fullDateTime(req.createdAt)}>{relativeTime(req.createdAt, now)}</time></span>
          </div>
        </div>
        {#if req.message}<blockquote>{req.message}</blockquote>{:else}<p class="muted small">No message.</p>{/if}
        <div class="row actions">
          <Button variant="ghost" disabled={busy} onclick={() => ondecide(req.member.did, false)}>Decline</Button>
          <Button variant="primary" icon="check" loading={busy} onclick={() => ondecide(req.member.did, true)}>Approve</Button>
        </div>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .req {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .who {
    display: flex;
    gap: var(--space-md);
    align-items: center;
  }
  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  blockquote {
    padding: var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
    white-space: pre-wrap;
  }
  .actions {
    justify-content: flex-end;
  }
</style>
