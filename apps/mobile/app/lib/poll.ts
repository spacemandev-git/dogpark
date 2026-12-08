/**
 * What a poll on a post says about itself: how long it has left, its share per option and who is
 * ahead. Pure, so the card's wording is tested without a device.
 */

import type { PollView } from '@dogpark/client-core';
import { plural } from './format.ts';

/** "Ends in 5h", "Ends in 12m", "Ends in under a minute". */
export function pollEndsIn(endsAt: number, now: number): string {
  const minutes = Math.floor((endsAt - now) / 60_000);
  if (minutes < 1) return 'Ends in under a minute';
  if (minutes < 60) return `Ends in ${minutes}m`;
  return `Ends in ${Math.floor(minutes / 60)}h`;
}

/** The line under a poll: "3 votes · Ends in 5h" while open, "Final results · 3 votes" after. */
export function pollSummary(poll: PollView, now: number): string {
  const votes = plural(poll.total, 'vote');
  return now < poll.endsAt ? `${votes} · ${pollEndsIn(poll.endsAt, now)}` : `Final results · ${votes}`;
}

/** Each option's share of the votes, as a whole percent. All zero before anyone votes. */
export function pollPercents(poll: PollView): number[] {
  return poll.options.map((o) => (poll.total > 0 ? Math.round((o.votes / poll.total) * 100) : 0));
}

/** Indexes of the options with the most votes; none when nobody voted. */
export function pollLeaders(poll: PollView): Set<number> {
  const most = Math.max(0, ...poll.options.map((o) => o.votes));
  return new Set(most === 0 ? [] : poll.options.flatMap((o, i) => (o.votes === most ? [i] : [])));
}

/** What a screen reader says for one option. */
export function pollOptionLabel(poll: PollView, index: number, open: boolean): string {
  const o = poll.options[index]!;
  const mine = poll.myVote === index ? ', your vote' : '';
  if (open && poll.myVote === null) return `${o.text}. Vote for this option`;
  const action = open && poll.myVote !== index ? '. Change your vote to this' : '';
  return `${o.text}, ${plural(o.votes, 'vote')}, ${pollPercents(poll)[index]} percent${mine}${action}`;
}
