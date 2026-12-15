<!--
  A safety number: a number two people can compare (in person or on a call) to check that nobody
  swapped a key. It is with the other person of a direct chat, or with one member of a group chat;
  a group chat with nobody chosen lists its members to pick from. Explains plainly what it does and
  doesn't protect.
-->
<script lang="ts">
  import type { UserRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Banner from '../../ui/Banner.svelte';
  import Icon from '../../icons/Icon.svelte';
  import Tag from '../../ui/Tag.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import type { LoadStatus } from '../../types.ts';
  import Card from '../../ui/Card.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { chatPath } from '../../paths.ts';
  import EncryptedBadge from './EncryptedBadge.svelte';

  interface Props {
    chatId: string;
    title: string;
    /** Your safety number with each person shown (usually one). */
    numbers: readonly { user: UserRow; digits: string; changed?: boolean }[];
    status?: LoadStatus;
    error?: string | null;
    /** A group chat has no single number. With nobody chosen, `members` are listed to pick from. */
    isGroup?: boolean;
    /** The other members of a group chat, and whether each one's key changed. */
    members?: readonly { user: UserRow; changed: boolean }[];
    /** Where the safety number with one member is. */
    memberHref?: (did: string) => string;
    back?: { href: string; label: string };
    /** Accepts a changed key, once the two people have compared the number again. */
    onaccept?: () => void;
    accepting?: boolean;
    acceptError?: string | null;
  }

  let {
    chatId,
    title,
    numbers,
    status = 'ready',
    error = null,
    isGroup = false,
    members = [],
    memberHref,
    back,
    onaccept,
    accepting = false,
    acceptError = null,
  }: Props = $props();
  const picking = $derived(isGroup && numbers.length === 0 && status === 'ready');
  const blocks = (digits: string) => digits.match(/.{1,5}/g) ?? [];
</script>

<PageHeader title="Safety number" subtitle={title} back={back ?? { href: chatPath(chatId), label: 'Back to chat' }} />
<div class="stack">
  <EncryptedBadge />
  <p>
    Messages in this chat are encrypted on your device and can only be decrypted by the people in it. To be sure you're talking to the
    right person, compare your safety number with theirs, in person or on a call. If they match, nobody is in the middle.
  </p>
  {#if picking}
    <h2 class="section-title">Who do you want to check?</h2>
    {#if members.length === 0}
      <p class="muted">There's nobody else in this chat.</p>
    {:else}
      <ul class="people" role="list">
        {#each members as m (m.user.did)}
          <li>
            <a class="person" href={memberHref?.(m.user.did)}>
              <Avatar name={m.user.displayName} seed={m.user.did} src={m.user.avatarUrl} size={40} />
              <span class="names"><strong>{m.user.displayName}</strong><span class="muted small">@{m.user.handle}</span></span>
              {#if m.changed}<Tag tone="warning" icon="key">Key changed</Tag>{/if}
              <Icon name="chevronRight" size={18} />
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if status === 'loading'}
    <Card><Skeleton width="40%" height="22px" /><Skeleton lines={2} /></Card>
  {:else if status === 'error'}
    <InlineError message={error ?? 'The safety number could not be worked out.'} />
  {/if}
  {#each numbers as n (n.user.did)}
    <Card>
      <h2 class="section-title">With {n.user.displayName}</h2>
      {#if n.changed}
        <Banner tone="warning" icon="key" title="{n.user.displayName}'s encryption key changed">
          This number is for their new key. They may have set up chat again, for example on a new device. It could also mean someone else is standing in
          for them. Compare it with {n.user.displayName} in person or on a call, and accept the new key only if it matches. Until then, your messages stay
          locked to their old key.
        </Banner>
        {#if onaccept}
          <div class="accept"><Button variant="primary" icon="check" loading={accepting} onclick={onaccept}>It matches, accept new key</Button></div>
        {/if}
        {#if acceptError}<Banner tone="danger">{acceptError}</Banner>{/if}
      {/if}
      <p class="digits" aria-label="Safety number {n.digits.split('').join(' ')}">
        {#each blocks(n.digits) as block, i (i)}<span>{block}</span>{/each}
      </p>
    </Card>
  {/each}
  <Card tone="quiet">
    <h2 class="section-title">Good to know</h2>
    <ul class="notes">
      <li>The servers only store encrypted messages. Nobody who runs them can read them.</li>
      <li>Keys are trusted the first time you chat. The safety number is how you check them.</li>
      <li>Within a chat, one key protects all messages until someone joins or leaves. If a device is stolen and unlocked, its chats can be read.</li>
    </ul>
  </Card>
</div>

<style>
  .accept {
    margin-top: var(--space-sm);
  }
  .people {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    overflow: hidden;
  }
  .people li + li {
    border-top: 1px solid var(--line);
  }
  .person {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    min-height: 56px;
    color: var(--ink);
    text-decoration: none;
  }
  .person:hover {
    background: var(--surface-alt);
  }
  .person:focus-visible {
    outline-offset: -3px;
  }
  .names {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .digits {
    display: grid;
    grid-template-columns: repeat(4, max-content);
    gap: var(--space-sm) var(--space-lg);
    justify-content: center;
    margin-top: var(--space-md);
    font-size: var(--text-xl);
    font-weight: var(--weight-bold);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.06em;
  }
  @media (max-width: 420px) {
    .digits {
      grid-template-columns: repeat(3, max-content);
      font-size: var(--text-lg);
    }
  }
  .notes {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin: var(--space-sm) 0 0;
    padding-left: var(--space-xl);
  }
</style>
