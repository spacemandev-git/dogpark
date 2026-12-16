// Data seam for channel pages: finding a channel by its space key, its messages, and the channel editor.
import { NSID, spaceUri } from '@dogpark/shared';
import type { UserRow } from '@dogpark/index';
import { goto } from '$app/navigation';
import { act } from '#lib/social/data/act.ts';
import { addPeople, channelMessageRow, channelRow } from '#lib/social/data/adapt.ts';
import { live } from '#lib/social/data/client.ts';
import { clientFor, perClient } from '#lib/social/data/remote.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { groupComposer } from '#lib/social/data/composer.svelte.ts';
import { report, setHidden } from '#lib/social/data/content.ts';
import { flairsIn } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { channelPath, groupPath } from '#lib/social/paths.ts';
import type { ChannelDraft } from '#lib/social/screens/drafts.ts';
import type { ComposerSubmit, GroupView } from '#lib/social/types.ts';

const channelsOf = (did: string) => {
  const client = clientFor(did);
  return perClient(client, 'channels', () => live(client.channels.mine));
};

export type ChannelLookup = { state: 'loading' } | { state: 'notFound' } | { state: 'ready'; channel: ReturnType<typeof channelRow>; lastReadSeq: number };

/** A channel of a group by the space key in its URL, among the channels the viewer may use. Reactive. */
export function channelBySkey(did: string, skey: string): ChannelLookup {
  const id = spaceUri({ authority: did, type: NSID.channelSpace, skey });
  const mine = channelsOf(did);
  const found = mine.current.data.find((g) => g.groupDid === did)?.channels.find((c) => c.id === id);
  if (found) return { state: 'ready', channel: channelRow(found), lastReadSeq: found.lastReadSeq };
  return mine.current.status === 'loading' ? { state: 'loading' } : { state: 'notFound' };
}

/**
 * One channel's messages. The unread divider stays where it was when the channel opened, while the
 * read marker itself follows the newest message on screen (`markRead`).
 */
export function channelData(did: string, getView: () => GroupView, channelId: string, lastReadAtOpen: number) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const feed = social.channels.messages(channelId);
  const messages = live(feed.messages);
  const composer = groupComposer({ groupDid: did });
  const list = () => messages.current.data?.messages ?? [];
  const channel = () => channelsOf(did).current.data.find((g) => g.groupDid === did)?.channels.find((c) => c.id === channelId);

  return {
    get group() {
      return getView().group;
    },
    get view() {
      return getView();
    },
    get channel() {
      const c = channel();
      return c ? channelRow(c) : null;
    },
    get viewer() {
      return session.viewer!;
    },
    get people() {
      const map = new Map<string, UserRow>();
      addPeople(map, list().map((m) => m.author));
      return map;
    },
    get messages() {
      return list().map(channelMessageRow);
    },
    get status() {
      return messages.current.status;
    },
    lastReadSeq: lastReadAtOpen,
    get hasOlder() {
      return messages.current.data?.hasMore ?? false;
    },
    get loadingOlder() {
      return messages.current.loadingMore;
    },
    get flairsOf() {
      return flairsIn(did);
    },
    composer,
    get now() {
      return clock.now;
    },
    /** The newest message's sequence number, for the read marker. */
    get newestSeq() {
      return list().reduce((max, m) => Math.max(max, m.seq), 0);
    },
    onsend: (draft: ComposerSubmit & { replyTo?: string }) =>
      composer.submit(draft, (content) => social.channels.send(channelId, { ...content, ...(draft.replyTo ? { replyTo: draft.replyTo } : {}) })),
    onloadolder: feed.loadOlder,
    ondelete(uri: string) {
      void act(() => social.channels.deleteMessage(uri), 'Message deleted.');
    },
    onhide: (uri: string, hidden: boolean) => setHidden(uri, hidden, 'Message'),
    onreport: (uri: string) => report(did, uri, { reason: 'other', text: '' }),
    onretry: retry,
  };
}

export function channelEditorData(did: string, getHandle: () => string, channelId?: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const state = $state({ saving: false, error: null as string | null });
  const run = async (work: () => Promise<string>) => {
    state.saving = true;
    state.error = null;
    try {
      await goto(await work());
    } catch (error) {
      state.error = messageOf(error);
    } finally {
      state.saving = false;
    }
  };
  return {
    get saving() {
      return state.saving;
    },
    get error() {
      return state.error;
    },
    onsave(draft: ChannelDraft) {
      void run(async () => {
        if (channelId) {
          await social.channels.update(channelId, draft);
          return channelPath(getHandle(), channelId);
        }
        return channelPath(getHandle(), await social.channels.create(did, draft));
      });
    },
    ondelete: channelId
      ? () =>
          void run(async () => {
            await social.channels.remove(channelId);
            return groupPath(getHandle(), 'channels');
          })
      : undefined,
  };
}
