/** Moderation: reporting, hiding and restoring content, and a group's report queue. */

import { writable, type Readable } from 'svelte/store';
import type { ModSubject, ReportReason } from '@dogpark/shared';
import { loading, ready, type Loadable } from './live.ts';
import { invalid, messageOf, type Session } from './session.ts';

export interface ModerationQueue {
  queue: Readable<Loadable<ModSubject[]>>;
  /** Fetches the queue again. The queue comes from the API, not a subscription, so it does not update by itself. */
  refresh(): Promise<void>;
}

export class Moderation {
  constructor(private readonly session: Session) {}

  /** Reports a post, comment, channel message (by URI) or a member (by DID) to a group's moderators. */
  async report(groupDid: string, subject: string, reason: ReportReason, text?: string): Promise<void> {
    if (text && text.length > 2000) throw invalid('Keep the report under 2,000 characters.');
    await this.session.api.call('POST /api/reports', { body: { groupDid, subject, reason, ...(text?.trim() ? { text: text.trim() } : {}) } });
  }

  async hide(uri: string): Promise<void> {
    await this.session.api.call('POST /api/moderation/hide', { body: { uri, hidden: true } });
  }

  async restore(uri: string): Promise<void> {
    await this.session.api.call('POST /api/moderation/hide', { body: { uri, hidden: false } });
  }

  async resolve(groupDid: string, subject: string): Promise<void> {
    await this.session.api.call('POST /api/moderation/resolve', { body: { groupDid, subject } });
  }

  /** A group's report queue, open subjects first, newest first. Loads on creation. */
  queue(groupDid: string): ModerationQueue {
    const store = writable<Loadable<ModSubject[]>>(loading([]));
    const refresh = async () => {
      store.update((s) => ({ ...s, status: 'loading', error: null }));
      try {
        const { subjects } = await this.session.api.call('GET /api/groups/:did/moderation/queue', { params: { did: groupDid } });
        store.set(ready([...subjects].sort((a, b) => (a.status === b.status ? b.updatedAt - a.updatedAt : a.status === 'open' ? -1 : 1))));
      } catch (error) {
        store.update((s) => ({ status: 'error', data: s.data, error: messageOf(error) }));
      }
    };
    void refresh();
    return { queue: { subscribe: store.subscribe }, refresh };
  }
}
