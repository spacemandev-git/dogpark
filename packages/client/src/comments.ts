/**
 * Builds a post's comment thread from the flat `post_comments` rows. Pure, so it is tested directly.
 *
 * Rules:
 * - Siblings are ordered oldest first, ties broken by URI, so the order never jumps between renders.
 * - A comment whose parent is not in the set (deleted, not indexed yet, or on another post) hangs
 *   under a placeholder node for that parent at the top level, so its replies stay together and the
 *   UI can say "deleted comment".
 * - Nesting stops at `LIMITS.commentDepthMax` levels; a deeper reply attaches to its deepest
 *   ancestor that is still allowed, matching where the server would put it.
 * - A parent chain that loops (malformed data from another app) is cut where it loops.
 */

import { LIMITS } from '@dogpark/shared';

export interface CommentLike {
  uri: string;
  postUri: string;
  parentUri: string;
  createdAt: number;
}

export interface CommentNode<C extends CommentLike> {
  uri: string;
  /** Null for a placeholder: a parent that is not available. */
  comment: C | null;
  /** 0 for the top level. Never more than `LIMITS.commentDepthMax - 1`. */
  depth: number;
  children: CommentNode<C>[];
}

/** Deepest depth a node may have: the top level is depth 0, so `commentDepthMax` levels end at `max - 1`. */
export const MAX_COMMENT_DEPTH = LIMITS.commentDepthMax - 1;

export function buildCommentTree<C extends CommentLike>(postUri: string, rows: readonly C[]): CommentNode<C>[] {
  const byUri = new Map<string, C>();
  for (const row of rows) if (row.postUri === postUri) byUri.set(row.uri, row);

  // Resolve each comment's effective parent: a known comment, a placeholder, or the top level.
  const parentOf = new Map<string, string | null>();
  for (const c of byUri.values()) {
    const parent = c.parentUri && c.parentUri !== c.uri ? c.parentUri : null;
    parentOf.set(c.uri, parent);
  }
  // Cut cycles: walk up from each comment; on a loop, the oldest comment in it becomes top level.
  const older = (x: C, y: C) => x.createdAt - y.createdAt || (x.uri < y.uri ? -1 : x.uri > y.uri ? 1 : 0);
  for (const start of byUri.keys()) {
    const path: string[] = [start];
    let cursor = parentOf.get(start) ?? null;
    while (cursor && byUri.has(cursor)) {
      const at = path.indexOf(cursor);
      if (at >= 0) {
        const loop = path.slice(at).map((uri) => byUri.get(uri)!);
        parentOf.set(loop.sort(older)[0]!.uri, null);
        break;
      }
      path.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
  }

  const nodes = new Map<string, CommentNode<C>>();
  const placeholders = new Map<string, CommentNode<C>>();
  const roots: CommentNode<C>[] = [];
  for (const c of byUri.values()) nodes.set(c.uri, { uri: c.uri, comment: c, depth: 0, children: [] });

  for (const c of byUri.values()) {
    const node = nodes.get(c.uri)!;
    const parent = parentOf.get(c.uri) ?? null;
    if (!parent) roots.push(node);
    else if (nodes.has(parent)) nodes.get(parent)!.children.push(node);
    else {
      let holder = placeholders.get(parent);
      if (!holder) {
        holder = { uri: parent, comment: null, depth: 0, children: [] };
        placeholders.set(parent, holder);
        roots.push(holder);
      }
      holder.children.push(node);
    }
  }

  const ordered = (list: CommentNode<C>[]) => list.sort(compareNodes);
  const place = (node: CommentNode<C>, depth: number): void => {
    node.depth = depth;
    if (depth >= MAX_COMMENT_DEPTH - 1) {
      // This node's children sit at the deepest level and cannot have children of their own, so
      // every further descendant joins them there, in time order.
      const flat: CommentNode<C>[] = [];
      const collect = (n: CommentNode<C>) => {
        for (const child of n.children) {
          flat.push(child);
          collect(child);
        }
      };
      collect(node);
      for (const child of flat) {
        child.depth = depth + 1;
        child.children = [];
      }
      node.children = ordered(flat);
      return;
    }
    ordered(node.children);
    for (const child of node.children) place(child, depth + 1);
  };
  ordered(roots);
  for (const root of roots) place(root, 0);
  return roots;
}

function compareNodes<C extends CommentLike>(a: CommentNode<C>, b: CommentNode<C>): number {
  const at = a.comment?.createdAt ?? earliest(a);
  const bt = b.comment?.createdAt ?? earliest(b);
  return at - bt || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0);
}

/** A placeholder sorts by its oldest reply, so it appears where its conversation started. */
function earliest<C extends CommentLike>(node: CommentNode<C>): number {
  let min = Number.POSITIVE_INFINITY;
  for (const child of node.children) min = Math.min(min, child.comment?.createdAt ?? earliest(child));
  return min;
}

/** Number of real comments in a tree (placeholders excluded). */
export function countComments<C extends CommentLike>(nodes: readonly CommentNode<C>[]): number {
  let n = 0;
  for (const node of nodes) n += (node.comment ? 1 : 0) + countComments(node.children);
  return n;
}
