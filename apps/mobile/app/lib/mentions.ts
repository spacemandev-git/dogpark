/** @mention autocomplete for composers: what the person is typing, and inserting the pick. */

import type { ResolvedMention } from '@dogpark/shared';

const ACTIVE_RE = /(^|[\s(])@([a-zA-Z0-9.-]{0,64})$/;

/** The handle fragment being typed at the end of `text` ("@pri" gives "pri"), or null. */
export function activeMentionQuery(text: string): string | null {
  const match = ACTIVE_RE.exec(text);
  return match ? match[2]! : null;
}

/** Replaces the fragment being typed with the full handle and a space. */
export function insertMention(text: string, handle: string): string {
  return text.replace(ACTIVE_RE, (_all, lead: string) => `${lead}@${handle} `);
}

/** Keeps only mentions whose `@handle` is still in the text, so deleted mentions do not become facets. */
export function liveMentions(text: string, mentions: readonly ResolvedMention[]): ResolvedMention[] {
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  return mentions.filter((m) => {
    const key = m.handle.toLowerCase();
    if (seen.has(key) || !lower.includes(`@${key}`)) return false;
    seen.add(key);
    return true;
  });
}
