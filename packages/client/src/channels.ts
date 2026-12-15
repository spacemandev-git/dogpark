/**
 * Group channels (live chat that is not encrypted, so it can be moderated): my channels grouped by
 * group with unread counts, one channel's messages with "load older", and channel actions.
 */

import { derived, writable, type Readable } from 'svelte/store';
import { LIMITS, type ContentInput } from '@dogpark/shared';
import type { ChannelMessageRow, ChannelReadRow, ChannelRow } from '@dogpark/index';
import { checkContent } from './feed.ts';
import { groupView, type GroupView } from './groups.ts';
import { combine, switchOn, type Loadable, type Paged, type RealtimeHub } from './live.ts';
import { parseEmbed, parseFacets, parseMedia, parseStringArray } from './parse.ts';
import { personFrom, type People, type PeopleMap } from './people.ts';
import type { ContentView } from './feed.ts';
import { invalid, type Session } from './session.ts';

export const CHANNEL_PAGE = 50;

export interface ChannelView {
  id: string;
  groupDid: string;
  name: string;
  description: string;
  /** Role IDs that may read and write; empty for every member. */
  readRoles: string[];
  messageSeq: number;
  lastMessageAt: number;
  createdAt: number;
  lastReadSeq: number;
  unread: number;
}

export interface ChannelGroup {
  group: GroupView | null;
  groupDid: string;
  channels: ChannelView[];
  unread: number;
}

export interface ChannelMessageView extends ContentView {
  channelId: string;
  seq: number;
  replyTo: string;
}

/** Unread messages in a channel: how far the channel's sequence is past my read marker. */
export function unreadCount(messageSeq: number, lastReadSeq: number): number {
  return Math.max(0, messageSeq - lastReadSeq);
}

/** Groups channels under their group, groups by name, channels by name. Pure, tested directly. */
export function groupChannels(channels: readonly ChannelRow[], reads: readonly ChannelReadRow[], groups: ReadonlyMap<string, GroupView>): ChannelGroup[] {
  const readByChannel = new Map<string, number>();
  for (const r of reads) readByChannel.set(r.channelId, Math.max(readByChannel.get(r.channelId) ?? 0, r.lastReadSeq));
  const out = new Map<string, ChannelGroup>();
  for (const c of channels) {
    const lastReadSeq = readByChannel.get(c.id) ?? 0;
    const view: ChannelView = {
      id: c.id,
      groupDid: c.groupDid,
      name: c.name,
      description: c.description,
      readRoles: parseStringArray(c.readRoles),
      messageSeq: c.messageSeq,
      lastMessageAt: c.lastMessageAt,
      createdAt: c.createdAt,
      lastReadSeq,
      unread: unreadCount(c.messageSeq, lastReadSeq),
    };
    let entry = out.get(c.groupDid);
    if (!entry) {
      entry = { group: groups.get(c.groupDid) ?? null, groupDid: c.groupDid, channels: [], unread: 0 };
      out.set(c.groupDid, entry);
    }
    entry.channels.push(view);
    entry.unread += view.unread;
  }
  for (const entry of out.values()) entry.channels.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return [...out.values()].sort((a, b) => (a.group?.name ?? a.groupDid).localeCompare(b.group?.name ?? b.groupDid));
}

function messageView(row: ChannelMessageRow, users: PeopleMap, me: string | null): ChannelMessageView {
  return {
    uri: row.uri,
    groupDid: row.groupDid,
    channelId: row.channelId,
    seq: row.seq,
    replyTo: row.replyTo,
    author: personFrom(row.authorDid, users.get(row.authorDid)),
    text: row.text,
    facets: parseFacets(row.text, row.facets),
    media: parseMedia(row.media),
    embed: parseEmbed(row.embed),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    hidden: row.hidden,
    isMine: row.authorDid === me,
  };
}

export class Channels {
  /** My channels grouped by group, with unread counts. */
  readonly mine: Readable<Loadable<ChannelGroup[]>>;
  /** Total unread channel messages, for a tab badge. */
  readonly unreadTotal: Readable<number>;

  constructor(
    private readonly hub: RealtimeHub,
    private readonly session: Session,
    private readonly people: People,
  ) {
    this.mine = combine([hub.view('my_channels', []), hub.view('my_channel_reads', []), hub.view('my_groups', [])] as const, ([channels, reads, groups]) =>
      groupChannels(channels, reads, new Map(groups.map((g) => [g.did, groupView(g)]))),
    );
    this.unreadTotal = derived(this.mine, (s) => s.data.reduce((n, g) => n + g.unread, 0));
  }

  /** A channel's messages, oldest first (chat order), with "load older". */
  messages(channelId: string): { messages: Readable<Paged<{ messages: ChannelMessageView[]; hasMore: boolean }>>; loadOlder: () => void } {
    const limit = writable(CHANNEL_PAGE);
    const rows = switchOn(limit, (n) => derived(this.hub.view('channel_messages', [channelId, n]), (s) => ({ ...s, data: { rows: s.data, n } })), { rows: [] as ChannelMessageRow[], n: CHANNEL_PAGE });
    const channel = derived(this.hub.view('my_channels', []), (s) => s.data.find((c) => c.id === channelId) ?? null);
    const raw = derived([rows, channel, this.session.me], ([r, c, me]) => ({ r, c, me: me?.did ?? null }));
    const messages = this.people.attach(
      raw,
      ({ r }) => r.data.rows.map((m) => m.authorDid),
      ({ r, c, me }, users) => {
        const sorted = r.data.rows.filter((m) => m.channelId === channelId).sort((a, b) => a.seq - b.seq);
        const newest = Math.max(c?.messageSeq ?? 0, sorted[sorted.length - 1]?.seq ?? 0);
        return {
          status: r.status,
          error: r.error,
          loadingMore: r.loadingMore,
          data: { messages: sorted.map((m) => messageView(m, users, me)), hasMore: newest - r.data.n > 0 && (sorted[0]?.seq ?? 0) > 1 },
        };
      },
    );
    return { messages, loadOlder: () => limit.update((n) => n + CHANNEL_PAGE) };
  }

  async send(channelId: string, input: ContentInput & { replyTo?: string }): Promise<string> {
    const body = { ...checkContent(input, LIMITS.messageTextMax), channelId, ...(input.replyTo ? { replyTo: input.replyTo } : {}) };
    return (await this.session.api.call('POST /api/channels/messages', { body })).uri;
  }

  async deleteMessage(uri: string): Promise<void> {
    await this.session.api.call('DELETE /api/channels/messages', { query: { uri } });
  }

  /** Moves my read marker forward to `seq` (never backward). */
  async markRead(channelId: string, seq: number): Promise<void> {
    if (!Number.isInteger(seq) || seq <= 0) return;
    await this.hub.call('mark_channel_read', { channelId, seq });
  }

  async create(groupDid: string, input: { name: string; description?: string; readRoles?: string[] }): Promise<string> {
    const name = input.name.trim();
    if (!name) throw invalid('Give the channel a name.');
    if (name.length > LIMITS.channelNameMax) throw invalid(`Channel names can be at most ${LIMITS.channelNameMax} characters.`);
    return (await this.session.api.call('POST /api/channels', { body: { ...input, name, groupDid } })).channelId;
  }

  async update(channelId: string, input: { name?: string; description?: string; readRoles?: string[] }): Promise<void> {
    if (input.name !== undefined && !input.name.trim()) throw invalid('Give the channel a name.');
    await this.session.api.call('PATCH /api/channels', { body: { ...input, channelId } });
  }

  async remove(channelId: string): Promise<void> {
    await this.session.api.call('DELETE /api/channels', { query: { channelId } });
  }
}
