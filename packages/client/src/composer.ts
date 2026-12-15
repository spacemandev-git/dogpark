/**
 * Composer helpers shared by every text box that writes a post, comment or message: mention
 * autocomplete, facets from what was typed, and link embeds.
 */

import {
  buildFacets,
  findMentionTokens,
  firstLink,
  isHttpUrl,
  type Embed,
  type Facet,
  type ResolvedMention,
  type UserSummary,
} from '@dogpark/shared';
import type { Session } from './session.ts';

/** The `@partial` being typed at the caret, if any: what to autocomplete and the range to replace. */
export function mentionQueryAt(text: string, caret: number): { query: string; start: number; end: number } | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s(\[{"'])@([a-zA-Z0-9.-]{0,64})$/.exec(before);
  if (!match) return null;
  const start = before.length - match[2]!.length - 1;
  return { query: match[2]!, start, end: caret };
}

/** Replaces the `@partial` at `range` with `@handle ` and returns the new text and caret. */
export function insertMention(text: string, range: { start: number; end: number }, handle: string): { text: string; caret: number } {
  const insert = `@${handle} `;
  return { text: text.slice(0, range.start) + insert + text.slice(range.end), caret: range.start + insert.length };
}

export class Composer {
  private readonly embedCache = new Map<string, Promise<Embed | null>>();

  constructor(private readonly session: Session) {}

  /** People matching what is typed after `@`, members of `groupDid` first when given. */
  async searchMentions(q: string, groupDid?: string, limit = 8): Promise<UserSummary[]> {
    const query = q.trim().replace(/^@/, '');
    if (!query) return [];
    const params: { q: string; groupDid?: string; limit?: number } = { q: query, limit };
    if (groupDid) params.groupDid = groupDid;
    return (await this.session.api.call('GET /api/users/search', { query: params })).users;
  }

  /**
   * Builds the text and facets to send. `mentions` are the people picked from autocomplete; an
   * `@handle` typed by hand that was never picked stays plain text.
   */
  prepare(text: string, mentions: readonly ResolvedMention[] = []): { text: string; facets: Facet[] } {
    const picked = mentions.filter((m) => findMentionTokens(text).some((t) => t.handle === m.handle.replace(/^@/, '').toLowerCase()));
    return { text, facets: buildFacets(text, picked) };
  }

  /** The first link in the text, which the composer offers to turn into an embed. */
  linkToEmbed(text: string): string | null {
    return firstLink(buildFacets(text));
  }

  /** Fetches a link's preview through the API (cached per URL for this session). */
  embed(url: string): Promise<Embed | null> {
    if (!isHttpUrl(url)) return Promise.resolve(null);
    let pending = this.embedCache.get(url);
    if (!pending) {
      pending = this.session.api.call('GET /api/embed', { query: { url } }).then((r) => r.embed);
      pending.catch(() => this.embedCache.delete(url));
      this.embedCache.set(url, pending);
    }
    return pending;
  }
}
