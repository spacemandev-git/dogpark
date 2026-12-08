/**
 * Reads the JSON columns of SpacetimeDB rows into typed values. Rows can carry records written by
 * other apps, so every parse is defensive: a malformed column becomes an empty value, never a throw.
 */

import {
  FLAIR_COLORS,
  sanitizeFacets,
  isHttpUrl,
  type Embed,
  type EventLocation,
  type Facet,
  type FlairColor,
  type MediaRef,
  type Power,
  POWERS,
} from '@dogpark/shared';
import type { CommentRow, RoleRow } from '@dogpark/stdb';

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseStringList(text: string): string[] {
  const value = parseJson(text);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function parseFacets(text: string, body: string): Facet[] {
  return sanitizeFacets(body, parseJson(text));
}

const MEDIA_KINDS = new Set(['image', 'video', 'audio', 'file']);

export function parseMedia(text: string): MediaRef[] {
  const value = parseJson(text);
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (m): m is MediaRef =>
        !!m &&
        typeof m === 'object' &&
        typeof (m as MediaRef).id === 'string' &&
        MEDIA_KINDS.has((m as MediaRef).kind) &&
        typeof (m as MediaRef).mime === 'string',
    )
    .slice(0, 10);
}

export function parseEmbed(text: string): Embed | null {
  const value = parseJson(text) as Embed | null;
  if (!value || typeof value !== 'object' || !isHttpUrl(value.url)) return null;
  const kind = ['link', 'video', 'audio', 'rich'].includes(value.kind) ? value.kind : 'link';
  return {
    url: value.url,
    kind,
    title: typeof value.title === 'string' ? value.title : undefined,
    description: typeof value.description === 'string' ? value.description : undefined,
    siteName: typeof value.siteName === 'string' ? value.siteName : undefined,
    image: isHttpUrl(value.image) ? value.image : undefined,
    player: value.player && isHttpUrl(value.player.url) ? value.player : undefined,
  };
}

export function parseLocation(text: string): EventLocation | null {
  const value = parseJson(text) as EventLocation | null;
  if (!value || typeof value !== 'object' || typeof value.name !== 'string') return null;
  return {
    name: value.name,
    address: typeof value.address === 'string' ? value.address : undefined,
    url: isHttpUrl(value.url) ? value.url : undefined,
  };
}

export function parsePowers(text: string): Power[] {
  return parseStringList(text).filter((p): p is Power => (POWERS as readonly string[]).includes(p));
}

export function flairColor(role: Pick<RoleRow, 'color'>): FlairColor | null {
  return (FLAIR_COLORS as readonly string[]).includes(role.color) ? (role.color as FlairColor) : null;
}

/** Roles that show a flair, in the group's display order. Built-in roles without a colour show none. */
export function flairsFor(roleIds: readonly string[], roles: readonly RoleRow[]): RoleRow[] {
  return roles
    .filter((r) => roleIds.includes(r.roleId) && !r.isBot && flairColor(r))
    .sort((a, b) => a.position - b.position);
}

export interface CommentNode {
  comment: CommentRow;
  children: CommentNode[];
}

/**
 * Turns a post's flat comment list into a tree, oldest first at every level. A comment whose parent
 * is missing (deleted, or not indexed yet) is shown at the top level rather than dropped.
 */
export function buildCommentTree(rows: readonly CommentRow[]): CommentNode[] {
  const nodes = new Map<string, CommentNode>();
  for (const comment of rows) nodes.set(comment.uri, { comment, children: [] });
  const roots: CommentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.comment.parentUri ? nodes.get(node.comment.parentUri) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (list: CommentNode[]) => {
    list.sort((a, b) => a.comment.createdAt - b.comment.createdAt);
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}

export function countComments(nodes: readonly CommentNode[]): number {
  return nodes.reduce((sum, n) => sum + 1 + countComments(n.children), 0);
}

/** One message in a channel or chat, as the grouping below needs it. */
export interface Groupable {
  seq: number;
  authorDid: string;
  createdAt: number;
}

export type MessageBlock<T extends Groupable> =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'unread'; key: string }
  | { kind: 'run'; key: string; authorDid: string; messages: T[] };

/** Messages from one author closer together than this share a header. */
const RUN_GAP_MS = 5 * 60 * 1000;

/**
 * Lays out a conversation: a divider per calendar day, an "unread" divider after `lastReadSeq`,
 * and consecutive messages by the same author within a few minutes grouped under one header.
 * The divider goes before someone else's message only: what `selfDid` sent while the chat was open is
 * not news to them.
 */
export function groupMessages<T extends Groupable>(
  messages: readonly T[],
  lastReadSeq: number,
  dayLabel: (ms: number) => string,
  selfDid = '',
): MessageBlock<T>[] {
  const sorted = [...messages].sort((a, b) => a.seq - b.seq);
  const blocks: MessageBlock<T>[] = [];
  let day = '';
  let run: Extract<MessageBlock<T>, { kind: 'run' }> | null = null;
  let unreadPlaced = lastReadSeq <= 0;
  for (const m of sorted) {
    const label = dayLabel(m.createdAt);
    if (label !== day) {
      day = label;
      blocks.push({ kind: 'day', key: `day-${m.seq}`, label });
      run = null;
    }
    if (!unreadPlaced && m.seq > lastReadSeq && m.authorDid !== selfDid) {
      blocks.push({ kind: 'unread', key: `unread-${m.seq}` });
      unreadPlaced = true;
      run = null;
    }
    const last = run?.messages[run.messages.length - 1];
    if (run && run.authorDid === m.authorDid && last && m.createdAt - last.createdAt < RUN_GAP_MS) {
      run.messages.push(m);
    } else {
      run = { kind: 'run', key: `run-${m.seq}`, authorDid: m.authorDid, messages: [m] };
      blocks.push(run);
    }
  }
  return blocks;
}

/** Initials for an avatar without a picture: up to two letters from the display name or handle. */
export function initials(name: string, fallback = '?'): string {
  // No \p{L} here: NativeScript's V8 is built without the ICU data Unicode property escapes need.
  const isWordChar = (ch: string) => ch.toLowerCase() !== ch.toUpperCase() || (ch >= '0' && ch <= '9');
  const words = [...name]
    .map((ch) => (isWordChar(ch) ? ch : ' '))
    .join('')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return fallback;
  const first = [...words[0]!][0] ?? '';
  const second = words.length > 1 ? ([...words[words.length - 1]!][0] ?? '') : ([...words[0]!][1] ?? '');
  return (first + second).toUpperCase();
}
