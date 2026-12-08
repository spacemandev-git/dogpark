/**
 * Polls on posts: the rules for a poll's options and how long it runs, and the JSON shapes the
 * index keeps (`post.poll`, `post.pollTally`). The question is the post's text. The options and
 * closing time are in the post's record; the votes are Dog Park's own and live only in the index.
 */

import { LIMITS } from './constants.ts';

/** A poll runs this long from the moment its post is created. */
export const POLL_DURATION_MS = 24 * 60 * 60 * 1000;

/** A poll as the index keeps it in `post.poll`. */
export interface Poll {
  options: string[];
  /** Epoch ms. Votes are refused from this moment on. */
  endsAt: number;
}

/** A poll as a post's record carries it. */
export interface PollRecord {
  options: string[];
  /** ISO 8601 instant. */
  endsAt: string;
}

/**
 * Checks a poll's options as the asker wrote them: trimmed, 2 to 6 of them, none empty, none
 * longer than `LIMITS.pollOptionMax`, no two the same ignoring case. Returns the cleaned options,
 * or a message for the person.
 */
export function checkPollOptions(raw: unknown): { options: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'A poll needs a list of options.' };
  const options = raw.map((o) => (typeof o === 'string' ? o.trim() : ''));
  if (options.length < LIMITS.pollOptionsMin) return { error: `A poll needs at least ${LIMITS.pollOptionsMin} options.` };
  if (options.length > LIMITS.pollOptionsMax) return { error: `A poll can have at most ${LIMITS.pollOptionsMax} options.` };
  if (options.some((o) => o.length === 0)) return { error: 'Every poll option needs some text.' };
  if (options.some((o) => o.length > LIMITS.pollOptionMax)) return { error: `Each poll option can be at most ${LIMITS.pollOptionMax} characters.` };
  const seen = new Set(options.map((o) => o.toLowerCase()));
  if (seen.size !== options.length) return { error: 'Two poll options are the same.' };
  return { options };
}

/**
 * The poll a post's record carries, as the index keeps it, or null when it has none or it is
 * malformed. It closes `POLL_DURATION_MS` after the post was created, whatever the record says:
 * another app cannot write a poll that runs longer.
 */
export function pollFromRecord(raw: unknown, createdAt: number): Poll | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const checked = checkPollOptions((raw as { options?: unknown }).options);
  if ('error' in checked) return null;
  return { options: checked.options, endsAt: createdAt + POLL_DURATION_MS };
}

export function pollRecord(poll: Poll): PollRecord {
  return { options: poll.options, endsAt: new Date(poll.endsAt).toISOString() };
}

/** Reads `post.poll`. Null for an empty column or anything malformed. */
export function parsePoll(json: string): Poll | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as { options?: unknown; endsAt?: unknown };
    if (!Array.isArray(v.options) || !v.options.every((o) => typeof o === 'string') || typeof v.endsAt !== 'number') return null;
    return { options: v.options as string[], endsAt: v.endsAt };
  } catch {
    return null;
  }
}

/** Reads `post.pollTally`: votes per option, as many as `options`, zeros for anything missing. */
export function parseTally(json: string, options: number): number[] {
  let raw: unknown = [];
  try {
    raw = json ? JSON.parse(json) : [];
  } catch {
    raw = [];
  }
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length: options }, (_, i) => {
    const n = list[i];
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  });
}

/** Whether two `post.poll` columns hold the same poll, however their JSON is written. */
export function samePoll(a: string, b: string): boolean {
  const x = parsePoll(a);
  const y = parsePoll(b);
  if (!x || !y) return !x && !y;
  return x.endsAt === y.endsAt && x.options.length === y.options.length && x.options.every((o, i) => o === y.options[i]);
}

export function pollOpen(poll: Poll, now: number): boolean {
  return now < poll.endsAt;
}
