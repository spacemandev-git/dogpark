/**
 * Actions on posts, comments and channel messages that the screens share: edit (keeping the
 * attachments, link preview and still-present mentions), delete, hide or restore, and report. Each
 * one tells the person how it went.
 */

import type { ContentView, PostView, SocialClient } from '@dogpark/client';
import { NSID, buildFacets, type ContentInput, type Facet, type ReportReason, type ResolvedMention } from '@dogpark/shared';
import type { PostActions } from '../actions.ts';
import { act } from './act.ts';
import { social } from './client.ts';
import { clientFor } from './remote.svelte.ts';

/** The mentions in a text, read back from its facets (the facet covers the `@handle` as written). */
export function mentionsIn(text: string, facets: readonly Facet[]): ResolvedMention[] {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const out: ResolvedMention[] = [];
  for (const f of facets) {
    for (const feature of f.features) {
      if (feature.$type !== NSID.mention) continue;
      const written = decoder.decode(bytes.slice(f.index.byteStart, f.index.byteEnd));
      if (written.startsWith('@')) out.push({ handle: written.slice(1), did: feature.did });
    }
  }
  return out;
}

/** New text for existing content: attachments and preview stay, mentions that are still there stay. */
export function editedContent(old: ContentView, text: string): ContentInput {
  const facets = buildFacets(text, mentionsIn(old.text, old.facets));
  const content: ContentInput = { text };
  if (facets.length) content.facets = facets;
  if (old.media.length) content.mediaIds = old.media.map((m) => m.id);
  if (old.embed) content.embed = old.embed;
  return content;
}

export function report(groupDid: string, subject: string, r: { reason: ReportReason; text: string }): void {
  void act(() => clientFor(groupDid).moderation.report(groupDid, subject, r.reason, r.text), 'Report sent to the group’s moderators.');
}

export function setHidden(uri: string, hidden: boolean, noun = 'Post'): void {
  void act(() => (hidden ? social.moderation.hide(uri) : social.moderation.restore(uri)), hidden ? `${noun} hidden. Only its author and moderators see it now.` : `${noun} restored.`);
}

/**
 * Post actions for a screen; `find` looks up the post being edited among those shown, and `client` is
 * the group's home's (`clientFor`), on a screen of one group.
 */
export function postActions(find: (uri: string) => ContentView | undefined, client: SocialClient = social): PostActions {
  return {
    onedit(uri, text) {
      const post = find(uri);
      if (!post) return;
      // The poll as shown goes along: a group's home elsewhere must not add or change one in an edit.
      const poll = 'poll' in post && (post as PostView).poll ? { options: (post as PostView).poll!.options.map((o) => o.text) } : undefined;
      void act(() => client.feed.editPost(uri, editedContent(post, text), poll), 'Post updated.');
    },
    ondelete(uri) {
      void act(() => client.feed.deletePost(uri), 'Post deleted.');
    },
    onhide: (uri, hidden) => setHidden(uri, hidden),
    onreport: report,
    async onvote(uri, option) {
      return (await act(async () => (await client.feed.vote(uri, option), true))) === true;
    },
  };
}
