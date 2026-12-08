// Data seam for channel pages: finding a channel by its space key, its messages, and the channel editor.
import { NSID, spaceUri } from '@dogpark/shared';
import type { UserRow } from '@dogpark/stdb';
import { goto } from '$app/navigation';
import { act } from '#lib/data/act.ts';
import { addPeople, channelMessageRow, channelRow } from '#lib/data/adapt.ts';
import { dp, live } from '#lib/data/client.ts';
import { clock } from '#lib/data/clock.svelte.ts';
import { groupComposer } from '#lib/data/composer.svelte.ts';
import { report, setHidden } from '#lib/data/content.ts';
import { flairsIn } from '#lib/data/groups.svelte.ts';
import { retry } from '#lib/data/retry.ts';
import { session } from '#lib/data/session.svelte.ts';
import { messageOf } from '#lib/errors.ts';
import { channelPath, groupPath } from '#lib/paths.ts';
import type { ChannelDraft } from '#lib/screens/drafts.ts';
import type { ComposerSubmit, GroupView } from '#lib/types.ts';

const mine = live(dp.channels.mine);

export type ChannelLookup = { state: 'loading' } | { state: 'notFound' } | { state: 'ready'; channel: ReturnType<typeof channelRow>; lastReadSeq: number };

/** A channel of a group by the space key in its URL, among the channels the viewer may use. Reactive. */
export function channelBySkey(did: string, skey: string): ChannelLookup {
  const id = spaceUri({ authority: did, type: NSID.channelSpace, skey });
  const found = mine.current.data.find((g) => g.groupDid === did)?.channels.find((c) => c.id === id);
  if (found) return { state: 'ready', channel: channelRow(found), lastReadSeq: found.lastReadSeq };
  return mine.current.status === 'loading' ? { state: 'loading' } : { state: 'notFound' };
}

/**
 * One channel's messages. The unread divider stays where it was when the channel opened, while the
 * read marker itself follows the newest message on screen (`markRead`).
 */
export function channelData(did: string, getView: () => GroupView, channelId: string, lastReadAtOpen: number) {
  const feed = dp.channels.messages(channelId);
  const messages = live(feed.messages);
  const composer = groupComposer({ groupDid: did });
  const list = () => messages.current.data?.messages ?? [];
  const channel = () => mine.current.data.find((g) => g.groupDid === did)?.channels.find((c) => c.id === channelId);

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
      composer.submit(draft, (content) => dp.channels.send(channelId, { ...content, ...(draft.replyTo ? { replyTo: draft.replyTo } : {}) })),
    onloadolder: feed.loadOlder,
    ondelete(uri: string) {
      void act(() => dp.channels.deleteMessage(uri), 'Message deleted.');
    },
    onhide: (uri: string, hidden: boolean) => setHidden(uri, hidden, 'Message'),
    onreport: (uri: string) => report(did, uri, { reason: 'other', text: '' }),
    onretry: retry,
  };
}

export function channelEditorData(did: string, getHandle: () => string, channelId?: string) {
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
          await dp.channels.update(channelId, draft);
          return channelPath(getHandle(), channelId);
        }
        return channelPath(getHandle(), await dp.channels.create(did, draft));
      });
    },
    ondelete: channelId
      ? () =>
          void run(async () => {
            await dp.channels.remove(channelId);
            return groupPath(getHandle(), 'channels');
          })
      : undefined,
  };
}
