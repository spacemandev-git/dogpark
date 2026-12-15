/** Notifications: the newest ones with "load more", the unread count, and marking them read. */

import { derived, writable, type Readable } from 'svelte/store';
import { NOTIFICATION_KINDS, type NotificationKind } from '@dogpark/shared';
import type { NotificationRow } from '@dogpark/index';
import { peek, switchOn, type Paged, type RealtimeHub } from './live.ts';
import { personFrom, type People, type Person } from './people.ts';

export const NOTIFICATION_PAGE = 50;

export interface NotificationView {
  id: bigint;
  kind: NotificationKind;
  actor: Person | null;
  groupDid: string;
  /** What to open: a space record URI, a channel ID, a chat ID or an event URI. */
  subjectUri: string;
  /** For a notification about a comment: the post it is under. Empty for the rest. */
  postUri: string;
  preview: string;
  createdAt: number;
  read: boolean;
}

export class Notifications {
  private readonly limit = writable(NOTIFICATION_PAGE);
  /** Newest first. Kinds this version does not know are left out. */
  readonly list: Readable<Paged<{ items: NotificationView[]; hasMore: boolean }>>;
  /** Unread among the loaded window (the newest `NOTIFICATION_PAGE` at least). */
  readonly unreadCount: Readable<number>;
  private readonly rows: Readable<Paged<{ rows: NotificationRow[]; n: number }>>;

  constructor(
    private readonly hub: RealtimeHub,
    people: People,
  ) {
    this.rows = switchOn(this.limit, (n) => derived(hub.view('my_notifications', [n]), (s) => ({ ...s, data: { rows: s.data, n } })), { rows: [] as NotificationRow[], n: NOTIFICATION_PAGE });
    this.list = people.attach(
      this.rows,
      (s) => s.data.rows.map((r) => r.actorDid).filter(Boolean),
      (s, users) => ({
        status: s.status,
        error: s.error,
        loadingMore: s.loadingMore,
        data: {
          items: s.data.rows
            .filter((r) => (NOTIFICATION_KINDS as readonly string[]).includes(r.kind))
            .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
            .map((r) => ({
              id: r.id,
              kind: r.kind as NotificationKind,
              actor: r.actorDid ? personFrom(r.actorDid, users.get(r.actorDid)) : null,
              groupDid: r.groupDid,
              subjectUri: r.subjectUri,
              postUri: r.postUri,
              preview: r.preview,
              createdAt: r.createdAt,
              read: r.readAt > 0,
            })),
          hasMore: s.data.rows.length >= s.data.n,
        },
      }),
    );
    this.unreadCount = derived(this.rows, (s) => s.data.rows.filter((r) => r.readAt === 0).length);
  }

  loadMore(): void {
    this.limit.update((n) => n + NOTIFICATION_PAGE);
  }

  /** Marks every notification up to `upToId` read; with no argument, every loaded one. */
  async markRead(upToId?: bigint): Promise<void> {
    let id = upToId;
    if (id === undefined) {
      const rows = peek(this.rows).data.rows;
      if (rows.length === 0) return;
      id = rows.reduce((max, r) => (r.id > max ? r.id : max), 0n);
    }
    await this.hub.call('mark_notifications_read', { upToId: id });
  }
}
