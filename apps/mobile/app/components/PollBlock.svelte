<!--
  A post's poll. Open and not voted: one tappable row per option. Voted or closed: a bar per option
  with its share and count, my choice ticked, and the leaders in bold once it has closed. While open,
  tapping another option changes the vote and "Take back vote" removes it. Votes are anonymous, so
  nothing here says who voted for what.
-->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  import type { PollView } from '@dogpark/client-core';
  import { formatCount } from '../lib/format.ts';
  import { pollLeaders, pollOptionLabel, pollPercents, pollSummary } from '../lib/poll.ts';
  import Icon from '../ui/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import { toastError } from '../ui/toast.ts';

  let { poll, onvote, ...rest }: {
    poll: PollView;
    /** Votes for an option, or with null takes the vote back. Without it the poll is shown, not voted in. */
    onvote?: (option: number | null) => Promise<void>;
    [key: string]: unknown;
  } = $props();

  let now = $state(Date.now());
  /** The option a vote is on its way for (-1 while taking a vote back), so taps wait for it. */
  let sending = $state<number | null>(null);

  const open = $derived(now < poll.endsAt);
  const showResults = $derived(!open || poll.myVote !== null);
  const percents = $derived(pollPercents(poll));
  const leaders = $derived(pollLeaders(poll));

  // The time left counts down, and the poll closes, while the card is on screen.
  $effect(() => {
    if (!open) return;
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  async function vote(option: number | null) {
    if (!onvote || sending !== null || !open || option === poll.myVote) return;
    sending = option ?? -1;
    try {
      await onvote(option);
    } catch (e) {
      toastError(e);
    } finally {
      sending = null;
      now = Date.now();
    }
  }

  /** Bar columns: the filled share, then the rest. A zero-width star column is written as 0. */
  function barColumns(pct: number): string {
    if (pct <= 0) return '0, *';
    if (pct >= 100) return '*, 0';
    return `${pct}*, ${100 - pct}*`;
  }
</script>

<stackLayout {...rest}>
  {#each poll.options as o, i (i)}
    {@const mine = poll.myVote === i}
    {@const tappable = open && !!onvote && !mine}
    {#if !showResults}
      <gridLayout rows="auto" columns="*" class="well" marginTop={i ? 8 : 0} minHeight={44} padding="10 14" opacity={sending === i ? 0.6 : 1}
        accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={pollOptionLabel(poll, i, open)}
        ontap={() => vote(i)}>
        <label text={o.text} class="ink w-semibold" textWrap={true} verticalAlignment="middle" />
      </gridLayout>
    {:else}
      {@const strong = open ? mine : leaders.has(i)}
      <gridLayout rows="auto" columns="*" class="well" marginTop={i ? 8 : 0} minHeight={44} padding={0} opacity={sending === i ? 0.6 : 1}
        accessible={true} accessibilityRole={tappable ? AccessibilityRole.Button : AccessibilityRole.StaticText}
        accessibilityState={mine ? AccessibilityState.Selected : undefined} accessibilityLabel={pollOptionLabel(poll, i, open)}
        ontap={() => (tappable ? vote(i) : undefined)}>
        <gridLayout rows="*" columns={barColumns(percents[i]!)} accessibilityHidden={true}>
          <stackLayout col={0} class="tint" borderRadius={14} opacity={strong ? 1 : 0.45} />
        </gridLayout>
        <gridLayout rows="auto" columns="auto, *, auto" padding="10 14" verticalAlignment="middle" accessibilityHidden={true}>
          {#if mine}<Icon col={0} name="checkCircle" size={18} class="ink" marginRight={6} />{/if}
          <label col={1} text={o.text} class="ink {strong ? 'w-bold' : 'w-medium'}" textWrap={true} verticalAlignment="middle" />
          <label col={2} text={`${percents[i]}% · ${formatCount(o.votes)}`} class="caption ink {strong ? 'w-bold' : ''}" marginLeft={8} verticalAlignment="middle" />
        </gridLayout>
      </gridLayout>
    {/if}
  {/each}
  <gridLayout rows="auto" columns="*, auto" marginTop={6}>
    <label col={0} text={pollSummary(poll, now)} class="caption soft" textWrap={true} verticalAlignment="middle" />
    {#if open && onvote && poll.myVote !== null}
      <Button col={1} text="Take back vote" variant="quiet" size="sm" busy={sending === -1} ontap={() => vote(null)} />
    {/if}
  </gridLayout>
</stackLayout>
