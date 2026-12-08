/**
 * People search and other people's public profiles. Both are API reads rather than subscriptions:
 * a profile gathers rows (memberships, RSVPs, posts across groups) that no per-user view hands
 * out, and the API decides what of them a viewer may see.
 */

import type { PublicProfile, UserSummary } from '@dogpark/shared';
import type { Session } from './session.ts';

export class Profiles {
  constructor(private readonly session: Session) {}

  /** Someone's public profile, by DID or handle (a leading `@` is fine). */
  get(didOrHandle: string): Promise<PublicProfile> {
    return this.session.api.call('GET /api/users/:did/profile', { params: { did: didOrHandle.trim().replace(/^@/, '') } });
  }

  /** People whose handle or name matches what was typed. Empty for an empty query. */
  async search(q: string, limit = 20): Promise<UserSummary[]> {
    const query = q.trim().replace(/^@/, '');
    if (!query) return [];
    return (await this.session.api.call('GET /api/users/search', { query: { q: query, limit } })).users;
  }
}
