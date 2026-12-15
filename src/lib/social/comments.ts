/** Builds the nested comment thread of a post from flat `CommentRow`s. */

import type { CommentRow } from '@dogpark/index';

/** Replies indent up to this depth; deeper replies line up under their deepest indented ancestor. */
export const VISUAL_DEPTH_MAX = 4;

export interface CommentNode {
  comment: CommentRow;
  children: CommentNode[];
  /** How far to indent, capped at `VISUAL_DEPTH_MAX`. */
  indent: number;
}

export function buildCommentTree(rows: readonly CommentRow[]): CommentNode[] {
  const sorted = [...rows].sort((a, b) => a.createdAt - b.createdAt);
  const nodes = new Map<string, CommentNode>();
  for (const comment of sorted) nodes.set(comment.uri, { comment, children: [], indent: 0 });
  const roots: CommentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.comment.parentUri ? nodes.get(node.comment.parentUri) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const setIndent = (list: CommentNode[], indent: number) => {
    for (const node of list) {
      node.indent = Math.min(indent, VISUAL_DEPTH_MAX);
      setIndent(node.children, indent + 1);
    }
  };
  setIndent(roots, 0);
  return roots;
}

export function countComments(nodes: readonly CommentNode[]): number {
  return nodes.reduce((n, node) => n + 1 + countComments(node.children), 0);
}
