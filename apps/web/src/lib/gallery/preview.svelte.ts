/**
 * Stand-ins for the dev gallery, which renders screens from fixtures: actions say plainly that
 * nothing was sent, and the composer kit simulates uploads so the attachment states can be reviewed.
 */

import { LIMITS, mediaKindForMime, type Embed } from '@dogpark/shared';
import { toasts } from '../ui/toast.svelte.ts';
import { hostOf } from '../embed.ts';
import { MENTIONABLE } from '../fixtures/index.ts';
import type { PostActions } from '../actions.ts';
import type { ComposerKit, Upload } from '../types.ts';

export function notConnected(what: string): () => void {
  return () => toasts.show(`${what}: not sent. This is the sample gallery, which isn't connected to a server.`, 'info');
}

export const previewPostActions: PostActions = {
  onedit: notConnected('Edit'),
  ondelete: notConnected('Delete'),
  onhide: notConnected('Hide'),
  onreport: notConnected('Report'),
  onvote: () => {
    notConnected('Vote')();
    return false;
  },
};

let nextId = 1;

/** A composer kit with simulated uploads and link previews, for reviewing the composer's states. */
export function previewComposer(initial: Partial<Pick<ComposerKit, 'uploads' | 'embed' | 'submitting' | 'error'>> = {}): ComposerKit {
  const state = $state({
    uploads: initial.uploads ?? ([] as Upload[]),
    embed: initial.embed ?? (null as Embed | null),
    submitting: initial.submitting ?? false,
    error: initial.error ?? (null as string | null),
  });

  function simulate(localId: string, big: boolean) {
    const timer = setInterval(() => {
      const u = state.uploads.find((x) => x.localId === localId);
      if (!u) return clearInterval(timer);
      if (u.status === 'uploading') {
        u.progress = Math.min(1, u.progress + 0.12);
        if (u.progress >= 1) u.status = big ? 'compressing' : 'ready';
      } else if (u.status === 'compressing') {
        u.status = 'ready';
        u.size = Math.min(u.size, LIMITS.attachmentMaxBytes - 1);
        clearInterval(timer);
      } else clearInterval(timer);
    }, big ? 600 : 250);
  }

  return {
    get uploads() {
      return state.uploads;
    },
    get embed() {
      return state.embed;
    },
    get submitting() {
      return state.submitting;
    },
    get error() {
      return state.error;
    },
    mentionResults: MENTIONABLE,
    onattach(files) {
      for (const file of files) {
        const localId = `u${nextId++}`;
        const kind = mediaKindForMime(file.type) ?? 'file';
        state.uploads.push({
          localId,
          name: file.name,
          kind,
          size: file.size,
          status: 'uploading',
          progress: 0,
          previewUrl: kind === 'image' ? URL.createObjectURL(file) : undefined,
          mediaId: `preview-${localId}`,
        });
        simulate(localId, file.size > LIMITS.attachmentMaxBytes);
      }
    },
    onremoveupload(localId) {
      state.uploads = state.uploads.filter((u) => u.localId !== localId);
    },
    onmentionquery() {
      // Fixture people are filtered by the composer itself.
    },
    onlink(url) {
      state.embed = url ? { url, kind: 'link', title: hostOf(url), siteName: hostOf(url) } : null;
    },
    onremoveembed() {
      state.embed = null;
    },
  };
}
