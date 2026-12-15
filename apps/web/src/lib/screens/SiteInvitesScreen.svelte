<!--
  Site admin: invite codes for Dog Park's own PDS, which sign-up requires. Make a code (how many
  accounts it may make, and a note of who it is for), copy it, see every code with what became of
  it, and switch one off. Only Dog Park's site admins reach it; anyone else sees why not.
-->
<script lang="ts">
  import { INVITE_CODE_MAX_USES, INVITE_NOTE_MAX, type InviteCodeStatus, type SiteInviteCode, type UserSummary } from '@dogpark/shared';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import LoadMore from '../ui/LoadMore.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Tag from '../ui/Tag.svelte';
  import TextField from '../ui/TextField.svelte';
  import ConfirmDialog from '../components/ConfirmDialog.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import { fullDateTime, plural, relativeTime } from '../format.ts';
  import { profilePath } from '../paths.ts';
  import { afterSend } from '../send.ts';
  import type { LoadStatus, SendResult } from '../types.ts';

  interface Props {
    /** False for anyone who is not a site admin: the screen says so and shows nothing else. */
    siteAdmin: boolean;
    codes: readonly SiteInviteCode[];
    status: LoadStatus;
    /** Set when this server cannot manage codes at all (no PDS admin password): what to tell the admin. */
    unavailable?: string | null;
    /** The code made a moment ago, shown large with a copy button until another is made. */
    justMade?: SiteInviteCode | null;
    creating?: boolean;
    createError?: string | null;
    /** Codes with a "switch off" in flight. */
    disabling?: readonly string[];
    hasMore?: boolean;
    loadingMore?: boolean;
    now?: number;
    /** Answers false (or a promise of false) when making the code failed, which keeps the form as it was. */
    oncreate: (input: { useCount: number; note: string }) => SendResult;
    oncopy: (code: string) => void;
    ondisable: (code: string) => void;
    onloadmore: () => void;
    onretry: () => void;
  }

  let {
    siteAdmin,
    codes,
    status,
    unavailable = null,
    justMade = null,
    creating = false,
    createError = null,
    disabling = [],
    hasMore = false,
    loadingMore = false,
    now,
    oncreate,
    oncopy,
    ondisable,
    onloadmore,
    onretry,
  }: Props = $props();

  let uses = $state('1');
  let note = $state('');
  let confirmOpen = $state(false);
  let toDisable = $state<string | null>(null);

  const useCount = $derived(Number(uses));
  const usesError = $derived(
    /^\d+$/.test(uses.trim()) && useCount >= 1 && useCount <= INVITE_CODE_MAX_USES ? null : `Use a whole number from 1 to ${INVITE_CODE_MAX_USES}.`,
  );

  const STATUS_LABEL: Record<InviteCodeStatus, string> = { available: 'Available', used: 'Used up', disabled: 'Switched off' };
  const STATUS_TONE: Record<InviteCodeStatus, 'success' | 'neutral' | 'danger'> = { available: 'success', used: 'neutral', disabled: 'danger' };

  const nameOf = (u: UserSummary) => u.displayName || (u.handle ? `@${u.handle}` : u.did);
</script>

<PageHeader title="Invite codes" subtitle="New Dog Park accounts need one of these to sign up." back={{ href: '/settings', label: 'Back to settings' }} />

{#if !siteAdmin}
  <EmptyState icon="lock" title="Only site admins can see this" body="Invite codes are issued by the people who run Dog Park. If someone needs one, ask them." />
{:else if unavailable}
  <Banner tone="warning" title="Invite codes aren’t available on this server">{unavailable}</Banner>
{:else}
  <div class="stack sections">
    <section class="card stack" aria-labelledby="inv-make">
      <h2 id="inv-make" class="section-title">Make a code</h2>
      <p class="small muted">
        Send the code to the person yourself. They enter it on the sign-up page after choosing “Create account”. People who already have an
        atproto account (Bluesky or another) don’t need one: they sign in with it.
      </p>
      <form
        class="stack"
        onsubmit={(e) => {
          e.preventDefault();
          if (usesError) return;
          afterSend(oncreate({ useCount, note: note.trim() }), () => {
            note = '';
            uses = '1';
          });
        }}
      >
        <div class="fields">
          <TextField
            label="Who is it for?"
            bind:value={note}
            maxlength={INVITE_NOTE_MAX}
            placeholder="Priya from the run club"
            hint="Optional. Only site admins see this."
          />
          <TextField label="Accounts it can make" bind:value={uses} inputmode="numeric" error={usesError} />
        </div>
        {#if createError}<Banner tone="danger">{createError}</Banner>{/if}
        <div><Button type="submit" variant="primary" icon="plus" loading={creating} disabled={!!usesError}>Make code</Button></div>
      </form>

      {#if justMade}
        <div class="made" role="status">
          <span class="small muted">New code{justMade.note ? ` for ${justMade.note}` : ''}</span>
          <div class="made-row">
            <code class="code big">{justMade.code}</code>
            <Button icon="copy" onclick={() => oncopy(justMade!.code)}>Copy</Button>
          </div>
          <span class="small muted">Good for {plural(justMade.useCount, 'account')}.</span>
        </div>
      {/if}
    </section>

    <section class="stack" aria-labelledby="inv-all" style:--gap="var(--space-sm)">
      <h2 id="inv-all" class="section-title">All codes</h2>
      {#if status === 'loading'}
        <div class="stack" aria-busy="true">{#each { length: 3 }, i (i)}<Skeleton height="88px" radius="var(--radius-lg)" />{/each}</div>
      {:else if status === 'error'}
        <InlineError message="Invite codes could not be loaded." {onretry} />
      {:else if codes.length === 0}
        <EmptyState compact icon="mail" title="No codes yet" body="Codes you make show up here, with who used them." />
      {:else}
        <ul class="list" role="list">
          {#each codes as item (item.code)}
            {@const busy = disabling.includes(item.code)}
            <li class="item">
              <div class="head">
                <code class="code">{item.code}</code>
                <Tag tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Tag>
              </div>
              {#if item.note}<p class="note">{item.note}</p>{/if}
              <p class="small muted">
                Made <time title={fullDateTime(item.createdAt)}>{relativeTime(item.createdAt, now)}</time>{item.createdBy ? ` by ${nameOf(item.createdBy)}` : ' outside Dog Park'}
                · {item.uses.length} of {plural(item.useCount, 'use')}
              </p>
              {#if item.uses.length}
                <ul class="uses-list small" role="list">
                  {#each item.uses as use (use.user.did + use.usedAt)}
                    <li>
                      {#if use.user.handle}<a href={profilePath(use.user.handle)}>{nameOf(use.user)}</a>{:else}<span class="did">{use.user.did}</span>{/if}
                      <span class="muted">signed up <time title={fullDateTime(use.usedAt)}>{relativeTime(use.usedAt, now)}</time></span>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if item.status === 'available'}
                <div class="row actions">
                  <Button size="sm" variant="ghost" icon="copy" onclick={() => oncopy(item.code)}>Copy</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="xCircle"
                    loading={busy}
                    onclick={() => {
                      toDisable = item.code;
                      confirmOpen = true;
                    }}>Switch off</Button
                  >
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <LoadMore {hasMore} loading={loadingMore} onclick={onloadmore} />
      {/if}
    </section>
  </div>
{/if}

<ConfirmDialog
  bind:open={confirmOpen}
  title="Switch this code off?"
  body="Nobody will be able to sign up with it any more. Accounts it already made are not affected. This can’t be undone."
  confirmLabel="Switch off"
  onconfirm={() => {
    if (toDisable) ondisable(toDisable);
    toDisable = null;
  }}
/>

<style>
  .sections {
    --gap: var(--space-xl);
  }
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 12rem;
    gap: var(--space-md);
    align-items: start;
  }
  @media (max-width: 560px) {
    .fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .made {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-lg);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .made-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-md);
  }
  .code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    overflow-wrap: anywhere;
  }
  .code.big {
    font-size: var(--text-lg);
    font-weight: var(--weight-bold);
  }
  .list {
    margin: 0;
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .item {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-md) var(--space-lg);
  }
  .item + .item {
    border-top: 1px solid var(--line);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }
  .note {
    font-weight: var(--weight-bold);
  }
  .uses-list {
    margin: 0;
    padding-left: var(--space-lg);
    display: grid;
    gap: 2px;
  }
  .did {
    overflow-wrap: anywhere;
  }
  .actions {
    justify-content: flex-end;
  }
</style>
