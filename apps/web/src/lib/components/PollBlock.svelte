<!--
  A post's poll, under its question (the post's text). While it is open and I have not voted, each
  option is a button. Once I have voted, or it has closed, the options show their share of the
  votes; while it is open I can tap another option to change my vote, or take it back. Who voted
  for what is never shown: only counts.
-->
<script lang="ts">
  import type { Poll } from '@dogpark/shared';
  import Icon from '../icons/Icon.svelte';
  import { fullDateTime, plural } from '../format.ts';

  interface Props {
    poll: Poll;
    tally: readonly number[];
    myVote?: number | null;
    now?: number;
    /**
     * Omitted when I cannot vote here (not a member): the results show instead of buttons. Answers
     * false when the vote did not go through (the action has already said why).
     */
    onvote?: (option: number | null) => Promise<boolean> | boolean | void;
  }

  let { poll, tally, myVote = null, now, onvote }: Props = $props();
  const uid = $props.id();

  // The clock the screens pass ticks every 30 s; without one, keep a minute tick of our own so
  // "Ends in" and the moment the poll closes stay true.
  let tick = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (tick = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  // An optimistic vote: shown from the tap until my vote arrives over the subscription, or the
  // call fails. `sent` marks that the server took it, so only its arrival is awaited.
  let pending = $state<{ option: number | null; sent: boolean } | null>(null);
  const guess = $derived(pending && !(pending.sent && pending.option === myVote) ? pending : null);

  const current = $derived(Math.max(now ?? 0, tick));
  const open = $derived(current < poll.endsAt);
  const mine = $derived(guess ? guess.option : myVote);
  const counts = $derived.by(() => {
    const c = poll.options.map((_, i) => tally[i] ?? 0);
    if (guess) {
      if (myVote !== null && c[myVote]! > 0) c[myVote]! -= 1;
      if (guess.option !== null) c[guess.option]! += 1;
    }
    return c;
  });
  const total = $derived(counts.reduce((a, b) => a + b, 0));
  const top = $derived(Math.max(0, ...counts));
  const showResults = $derived(!open || mine !== null || !onvote);
  const status = $derived(open ? `${plural(total, 'vote')} · ${endsIn(poll.endsAt - current)}` : `Final results · ${plural(total, 'vote')}`);

  function endsIn(ms: number): string {
    const minutes = Math.max(1, Math.ceil(ms / 60_000));
    if (minutes < 60) return `Ends in ${minutes}m`;
    const hours = Math.floor(minutes / 60);
    return `Ends in ${hours}h${minutes % 60 && hours < 6 ? ` ${minutes % 60}m` : ''}`;
  }

  function percent(n: number): number {
    return total ? Math.round((n / total) * 100) : 0;
  }

  async function vote(option: number | null) {
    if (!onvote || !open || (pending && !pending.sent) || option === mine) return;
    pending = { option, sent: false };
    let ok = false;
    try {
      ok = (await onvote(option)) !== false;
    } finally {
      if (ok && option !== myVote) {
        pending = { option, sent: true };
        // If the subscription is slow or the poll changed meanwhile, stop guessing after a while.
        setTimeout(() => {
          if (pending?.sent && pending.option === option) pending = null;
        }, 8_000);
      } else pending = null;
    }
  }
</script>

<section class="poll" aria-labelledby="{uid}-label" aria-busy={pending && !pending.sent ? 'true' : undefined}>
  <span id="{uid}-label" class="visually-hidden">Poll</span>
  {#if showResults}
    <ul class="options" role="list">
      {#each poll.options as text, i (i)}
        {@const share = percent(counts[i]!)}
        {@const lead = !open && total > 0 && counts[i] === top}
        {@const chosen = mine === i}
        <li>
          {#if open && onvote}
            <button
              type="button"
              class={['bar', { chosen, lead }]}
              aria-pressed={chosen}
              aria-label="{text}: {share}%, {plural(counts[i]!, 'vote')}{chosen ? ', your vote' : '. Vote for this instead'}"
              disabled={!!pending && !pending.sent}
              onclick={() => vote(i)}
            >
              {@render result(text, share, i, chosen, lead)}
            </button>
          {:else}
            <div class={['bar', { chosen, lead }]}>
              {@render result(text, share, i, chosen, lead)}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <ul class="options" role="list">
      {#each poll.options as text, i (i)}
        <li><button type="button" class="choice" disabled={!!pending && !pending.sent} onclick={() => vote(i)}>{text}</button></li>
      {/each}
    </ul>
  {/if}
  <p class="status">
    <span title={open ? `Closes ${fullDateTime(poll.endsAt)}` : `Closed ${fullDateTime(poll.endsAt)}`}>{status}</span>
    {#if open && onvote && mine !== null}
      <span aria-hidden="true">·</span>
      <button type="button" class="take-back" disabled={!!pending && !pending.sent} onclick={() => vote(null)}>Take back vote</button>
    {/if}
  </p>
</section>

{#snippet result(text: string, share: number, i: number, chosen: boolean, lead: boolean)}
  <span class="fill" style:width="{share}%" aria-hidden="true"></span>
  <span class="label">
    {#if chosen}<Icon name="check" size={16} />{/if}
    <span class="text">{text}</span>
  </span>
  <span class="num" title={plural(counts[i]!, 'vote')}>{share}%<span class="visually-hidden">, {plural(counts[i]!, 'vote')}{chosen ? ', your vote' : ''}{lead ? ', most votes' : ''}</span></span>
{/snippet}

<style>
  .poll {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .options {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .choice {
    width: 100%;
    min-height: 44px;
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-pill);
    border: 1px solid var(--primary-strong);
    background: var(--surface);
    color: var(--primary-strong);
    font-weight: var(--weight-bold);
    text-align: center;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .choice:hover:not(:disabled) {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .bar {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    width: 100%;
    min-height: 44px;
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-md);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    text-align: left;
    overflow: hidden;
    isolation: isolate;
  }
  button.bar {
    cursor: pointer;
  }
  button.bar:hover:not(:disabled) {
    border-color: var(--control-line);
  }
  .bar.chosen {
    border-color: var(--primary-strong);
  }
  .fill {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: -1;
    background: var(--surface-alt);
    transition: width 200ms ease;
  }
  .chosen .fill,
  .lead .fill {
    background: var(--primary);
  }
  .label {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .text {
    overflow-wrap: anywhere;
  }
  .lead .text,
  .chosen .text {
    font-weight: var(--weight-bold);
  }
  .num {
    font-variant-numeric: tabular-nums;
    font-weight: var(--weight-semibold);
    color: var(--ink-soft);
  }
  .lead .num {
    color: var(--ink);
    font-weight: var(--weight-bold);
  }
  .status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    margin: 0;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .take-back {
    min-height: 32px;
    padding: 0 var(--space-xs);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--primary-strong);
    font-weight: var(--weight-bold);
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .take-back:hover:not(:disabled) {
    text-decoration: underline;
  }
  button:disabled {
    cursor: progress;
  }
  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
  }
</style>
