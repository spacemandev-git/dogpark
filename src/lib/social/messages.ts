/** Groups chat and channel messages by day, then into runs by the same author a few minutes apart. */

import { dayLabel, isSameDay } from './format.ts';
import type { Embed, EncryptedMediaRef, Facet, MediaRef } from '@dogpark/shared';
import type { ChannelMessageRow } from '@dogpark/index';
import { parseEmbed, parseFacets, parseMedia } from './rows.ts';
import type { ChatMessageView } from './types.ts';

export interface MessageLike {
  seq: number;
  authorDid: string;
  createdAt: number;
}

export interface MessageRun<T> {
  authorDid: string;
  items: T[];
}

export interface MessageDay<T> {
  key: string;
  label: string;
  runs: MessageRun<T>[];
}

const RUN_GAP_MS = 5 * 60_000;

export function groupMessages<T extends MessageLike>(messages: readonly T[], now: number = Date.now()): MessageDay<T>[] {
  const sorted = [...messages].sort((a, b) => a.seq - b.seq);
  const days: MessageDay<T>[] = [];
  for (const message of sorted) {
    let day = days[days.length - 1];
    const lastRun = day?.runs[day.runs.length - 1];
    const lastItem = lastRun?.items[lastRun.items.length - 1];
    if (!day || !lastItem || !isSameDay(lastItem.createdAt, message.createdAt)) {
      day = { key: `d${message.seq}`, label: dayLabel(message.createdAt, now), runs: [] };
      days.push(day);
    }
    const run = day.runs[day.runs.length - 1];
    const prev = run?.items[run.items.length - 1];
    if (run && prev && run.authorDid === message.authorDid && message.createdAt - prev.createdAt < RUN_GAP_MS) {
      run.items.push(message);
    } else {
      day.runs.push({ authorDid: message.authorDid, items: [message] });
    }
  }
  return days;
}

/** One message as the message list renders it, from a channel row or a decrypted chat message. */
export interface MessageItem extends MessageLike {
  key: string;
  text: string;
  facets: Facet[];
  media: MediaRef[];
  encryptedMedia: EncryptedMediaRef[];
  embed: Embed | null;
  replyTo: { authorDid: string; text: string } | null;
  /** The reference a reply sends: a record URI in channels, a sequence number in chats. */
  ref: string;
  hidden: boolean;
  deleted: boolean;
  pending: boolean;
  /** This device could not decrypt it. */
  unreadable: boolean;
  /** Why, when known (see `ChatMessageView.unreadableReason`). */
  unreadableReason?: ChatMessageView['unreadableReason'];
  /** A message of mine that did not send. */
  failed?: ChatMessageView['failed'];
  progress?: number | null;
}

export function channelItems(rows: readonly ChannelMessageRow[]): MessageItem[] {
  const byUri = new Map(rows.map((r) => [r.uri, r]));
  return rows.map((row) => {
    const parent = row.replyTo ? byUri.get(row.replyTo) : undefined;
    return {
      key: row.uri,
      seq: row.seq,
      authorDid: row.authorDid,
      createdAt: row.createdAt,
      text: row.text,
      facets: parseFacets(row.facets),
      media: parseMedia(row.media),
      encryptedMedia: [],
      embed: parseEmbed(row.embed),
      replyTo: row.replyTo ? { authorDid: parent?.authorDid ?? '', text: parent?.text ?? 'An earlier message' } : null,
      ref: row.uri,
      hidden: row.hidden,
      deleted: false,
      pending: false,
      unreadable: false,
    };
  });
}

export function chatItems(messages: readonly ChatMessageView[]): MessageItem[] {
  const bySeq = new Map(messages.map((m) => [m.seq, m]));
  return messages.map((m) => {
    const replySeq = m.payload?.replyTo;
    const parent = replySeq ? bySeq.get(replySeq) : undefined;
    return {
      key: m.key ?? `${m.seq}${m.pending ? 'p' : ''}`,
      seq: m.seq,
      authorDid: m.senderDid,
      createdAt: m.createdAt,
      text: m.deleted ? '' : (m.payload?.text ?? ''),
      facets: m.payload?.facets ?? [],
      media: [],
      encryptedMedia: m.payload?.media ?? [],
      embed: m.payload?.embed ?? null,
      replyTo: replySeq ? { authorDid: parent?.senderDid ?? '', text: parent?.payload?.text ?? 'An earlier message' } : null,
      ref: String(m.seq),
      hidden: false,
      deleted: m.deleted,
      pending: !!m.pending,
      unreadable: !m.deleted && !m.payload,
      unreadableReason: m.unreadableReason,
      failed: m.failed ?? null,
      progress: m.progress ?? null,
    };
  });
}
