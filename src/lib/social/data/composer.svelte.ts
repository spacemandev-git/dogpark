/**
 * Live composer kits: what a composer needs besides its text. Group composers upload each file as
 * soon as it is attached (`social.media.upload`, with real progress, "compressing" and failure states),
 * look up @mentions among the group's people, and fetch link previews through the API. The chat
 * composer only holds the files: the chat engine encrypts and uploads them when the message is sent.
 */

import { mediaKindForMime, type ContentInput, type Embed, type UserSummary } from '@dogpark/shared';
import type { PickedFile, UploadState } from '@dogpark/client';
import { messageOf } from '../errors.ts';
import type { ComposerKit, ComposerSubmit, Upload } from '../types.ts';
import { social } from './client.ts';
import { clientFor } from './remote.svelte.ts';
import { pickedFromFile } from './platform.ts';

let nextId = 1;

export interface LiveComposer extends ComposerKit {
  /**
   * Sends a draft with `send`, showing "sending" meanwhile. On success the attachments and preview
   * are cleared and it answers true; on failure the error shows in the composer and the draft stays.
   */
  submit(draft: ComposerSubmit, send: (content: ContentInput & { poll?: { options: string[] } }) => Promise<unknown>): Promise<boolean>;
  /** Drops attachments, preview and error, for when the composer is closed. */
  reset(): void;
}

interface Options {
  /** Uploads go to this group's media scope and mentions rank its members first. */
  groupDid: string;
}

/** A composer for posts, comments and channel messages in one group. */
export function groupComposer({ groupDid }: Options): LiveComposer {
  // Files, mentions and link previews of a group elsewhere come from its home.
  const social = clientFor(groupDid);
  const state = $state({
    uploads: [] as Upload[],
    embed: null as Embed | null,
    mentionResults: [] as UserSummary[],
    submitting: false,
    error: null as string | null,
  });
  const cancels = new Map<string, () => void>();
  let link: string | null = null;
  const dismissed = new Set<string>();
  let mentionSeq = 0;

  function patch(localId: string, change: Partial<Upload>) {
    const u = state.uploads.find((x) => x.localId === localId);
    if (u) Object.assign(u, change);
  }

  function follow(localId: string, s: UploadState) {
    switch (s.phase) {
      case 'uploading':
        return patch(localId, { status: 'uploading', progress: s.fraction });
      case 'processing':
        return patch(localId, { status: s.compressing ? 'compressing' : 'uploading', progress: 1 });
      case 'ready':
        return patch(localId, { status: 'ready', progress: 1, mediaId: s.media.id, size: s.media.size });
      case 'failed':
        return patch(localId, { status: 'failed', error: s.error });
      case 'cancelled':
        return;
    }
  }

  return {
    get uploads() {
      return state.uploads;
    },
    get embed() {
      return state.embed;
    },
    get mentionResults() {
      return state.mentionResults;
    },
    get submitting() {
      return state.submitting;
    },
    get error() {
      return state.error;
    },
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
        });
        const upload = social.media.upload(pickedFromFile(file), { kind: 'group', id: groupDid });
        const off = upload.state.subscribe((s) => follow(localId, s));
        cancels.set(localId, () => {
          off();
          upload.cancel();
        });
        // Failures are shown through `state`; the rejection itself needs no handler.
        upload.done.catch(() => {});
      }
    },
    onremoveupload(localId) {
      cancels.get(localId)?.();
      cancels.delete(localId);
      const gone = state.uploads.find((u) => u.localId === localId);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      state.uploads = state.uploads.filter((u) => u.localId !== localId);
    },
    onmentionquery(query) {
      const seq = ++mentionSeq;
      if (!query) {
        state.mentionResults = [];
        return;
      }
      social.composer.searchMentions(query, groupDid).then(
        (users) => {
          if (seq === mentionSeq) state.mentionResults = users;
        },
        () => {
          // Autocomplete is a convenience; a failed lookup just offers nobody.
        },
      );
    },
    onlink(url) {
      link = url;
      if (!url || dismissed.has(url)) {
        if (!url) state.embed = null;
        return;
      }
      social.composer.embed(url).then(
        (embed) => {
          if (link === url && !dismissed.has(url)) state.embed = embed;
        },
        () => {
          // No preview is fine; the link still posts as a link.
        },
      );
    },
    onremoveembed() {
      if (state.embed) dismissed.add(state.embed.url);
      state.embed = null;
    },
    async submit(draft, send) {
      state.submitting = true;
      state.error = null;
      try {
        const { text, facets } = social.composer.prepare(draft.text, draft.mentions);
        const content: ContentInput & { poll?: { options: string[] } } = { text };
        if (draft.poll) content.poll = { options: draft.poll.options };
        if (facets.length) content.facets = facets;
        if (draft.mediaIds.length) content.mediaIds = draft.mediaIds;
        if (state.embed) content.embed = state.embed;
        await send(content);
        this.reset();
        return true;
      } catch (error) {
        state.error = messageOf(error);
        return false;
      } finally {
        state.submitting = false;
      }
    },
    reset() {
      for (const u of state.uploads) if (u.previewUrl) URL.revokeObjectURL(u.previewUrl);
      cancels.clear();
      state.uploads = [];
      state.embed = null;
      state.error = null;
    },
  };
}

export interface ChatComposer extends ComposerKit {
  /** The picked files of these attachment IDs, to hand to `social.chats.sendFiles`. */
  filesFor(mediaIds: readonly string[]): PickedFile[];
  reset(): void;
}

/** A composer for an encrypted chat: files wait on the device until the message is sent. */
export function chatComposer(): ChatComposer {
  const state = $state({ uploads: [] as Upload[], mentionResults: [] as UserSummary[], error: null as string | null });
  const files = new Map<string, PickedFile>();
  return {
    get uploads() {
      return state.uploads;
    },
    embed: null,
    get mentionResults() {
      return state.mentionResults;
    },
    submitting: false,
    get error() {
      return state.error;
    },
    onattach(picked) {
      for (const file of picked) {
        const localId = `c${nextId++}`;
        const kind = mediaKindForMime(file.type) ?? 'file';
        files.set(localId, pickedFromFile(file));
        // "Ready" to the composer: nothing is uploaded until the message is encrypted and sent.
        state.uploads.push({ localId, name: file.name, kind, size: file.size, status: 'ready', progress: 1, mediaId: localId, previewUrl: kind === 'image' ? URL.createObjectURL(file) : undefined });
      }
    },
    onremoveupload(localId) {
      const gone = state.uploads.find((u) => u.localId === localId);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      files.delete(localId);
      state.uploads = state.uploads.filter((u) => u.localId !== localId);
    },
    onmentionquery(query) {
      if (!query) state.mentionResults = [];
    },
    onlink() {},
    onremoveembed() {},
    filesFor(ids) {
      return ids.map((id) => files.get(id)).filter((f): f is PickedFile => !!f);
    },
    reset() {
      for (const u of state.uploads) if (u.previewUrl) URL.revokeObjectURL(u.previewUrl);
      files.clear();
      state.uploads = [];
      state.error = null;
    },
  };
}
