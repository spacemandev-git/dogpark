// Data seam for a single post and its comments.
import type { CommentView } from '@dogpark/client';
import { NSID, recordUri } from '@dogpark/shared';
import type { UserRow } from '@dogpark/index';
import { act } from '#lib/social/data/act.ts';
import { addPeople, commentRow, postRow } from '#lib/social/data/adapt.ts';
import { live } from '#lib/social/data/client.ts';
import { clientFor } from '#lib/social/data/remote.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { groupComposer } from '#lib/social/data/composer.svelte.ts';
import { postActions, report, setHidden } from '#lib/social/data/content.ts';
import { flairsIn } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import type { ComposerSubmit, GroupView } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

export function postData(did: string, getView: () => GroupView, author: string, rkey: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const uri = recordUri({ authority: did, type: NSID.boardSpace, skey: 'self', repo: author, collection: NSID.post, rkey });
  const thread = live(social.feed.post(uri));
  const composer = groupComposer({ groupDid: did });
  const comments = (): CommentView[] => {
    const out: CommentView[] = [];
    const walk = (nodes: typeof thread.current.data.comments) => {
      for (const n of nodes) {
        if (n.comment) out.push(n.comment);
        walk(n.children);
      }
    };
    walk(thread.current.data.comments);
    return out;
  };

  return {
    get group() {
      return getView().group;
    },
    get view() {
      return getView();
    },
    get viewer() {
      return session.viewer!;
    },
    get people() {
      const map = new Map<string, UserRow>();
      const post = thread.current.data.post;
      addPeople(map, [...(post ? [post.author] : []), ...comments().map((c) => c.author)]);
      return map;
    },
    get post() {
      const post = thread.current.data.post;
      return post ? postRow(post) : null;
    },
    get status() {
      // A post that is not there yet while the thread loads is "loading", not "gone".
      const s = thread.current;
      return s.status === 'loading' && !s.data.post ? 'loading' : s.status === 'error' && !s.data.post ? 'error' : 'ready';
    },
    get comments() {
      return comments().map(commentRow);
    },
    get commentsStatus() {
      return thread.current.status;
    },
    get flairsOf() {
      return flairsIn(did);
    },
    composer,
    actions: postActions((u) => (thread.current.data.post?.uri === u ? thread.current.data.post : undefined), social),
    get now() {
      return clock.now;
    },
    oncomment(draft: ComposerSubmit & { parentUri?: string }) {
      // A reply comes from its own small composer: no attachments or preview from the main one.
      if (draft.parentUri) {
        const parentUri = draft.parentUri;
        const { text, facets } = social.composer.prepare(draft.text, draft.mentions);
        return social.feed.createComment(uri, { text, ...(facets.length ? { facets } : {}), parentUri }).then(
          () => true,
          (error: unknown) => {
            toasts.show(messageOf(error), 'danger', 7000);
            return false;
          },
        );
      }
      return composer.submit(draft, (content) => social.feed.createComment(uri, content));
    },
    ondeletecomment(commentUri: string) {
      void act(() => social.feed.deleteComment(commentUri), 'Comment deleted.');
    },
    onhidecomment: (commentUri: string, hidden: boolean) => setHidden(commentUri, hidden, 'Comment'),
    onreportcomment: (commentUri: string, r: Parameters<typeof report>[2]) => report(did, commentUri, r),
    onretry: retry,
  };
}
