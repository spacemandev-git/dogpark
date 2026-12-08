/**
 * Media for posts, comments, channel messages, avatars and banners: checks with `planUpload`
 * before sending, uploads with progress, the "being compressed" state, and media URLs that work on
 * platforms whose image views send no cookie.
 */

import { derived, writable, type Readable } from 'svelte/store';
import {
  RAW_PATHS,
  formatBytes,
  mediaKindForMime,
  planUpload,
  type MediaInfo,
  type MediaScopeKind,
  type UploadPlan,
} from '@dogpark/shared';
import { ApiClientError, cancelSource, isApiError } from './api.ts';
import type { PickedFile } from './platform.ts';
import type { Session } from './session.ts';

export type UploadState =
  | { phase: 'uploading'; sent: number; total: number; /** 0 to 1. */ fraction: number }
  /** The bytes are on the server, which is re-encoding (and, if `compressing`, shrinking) the file. */
  | { phase: 'processing'; compressing: boolean }
  | { phase: 'ready'; media: MediaInfo }
  | { phase: 'failed'; error: string }
  | { phase: 'cancelled' };

export interface Upload {
  file: { name: string; type: string; size: number };
  /** What the server will do with the file. */
  plan: UploadPlan;
  state: Readable<UploadState>;
  /** Resolves with the stored media, or rejects with an `ApiClientError`. */
  done: Promise<MediaInfo>;
  cancel(): void;
}

/** Whether a file may be attached, and if not why, before anything is uploaded. */
export function checkAttachment(file: { type: string; size: number }): UploadPlan {
  return planUpload(file.type, file.size);
}

export class Media {
  constructor(private readonly session: Session) {}

  /**
   * Starts uploading a file for a group (`scopeId` = group DID) or a profile (`scopeId` = '').
   * A file `planUpload` rejects fails at once, without a request.
   */
  upload(file: PickedFile, scope: { kind: Exclude<MediaScopeKind, 'chat'>; id: string }, alt?: string): Upload {
    const plan = planUpload(file.type, file.size);
    const state = writable<UploadState>({ phase: 'uploading', sent: 0, total: file.size, fraction: 0 });
    const { token, cancel } = cancelSource();
    const meta = { name: file.name, type: file.type, size: file.size };
    if (plan.action === 'reject') {
      state.set({ phase: 'failed', error: plan.reason });
      const done = Promise.reject(new ApiClientError('UnsupportedMedia', plan.reason, 0));
      done.catch(() => {});
      return { file: meta, plan, state: { subscribe: state.subscribe }, done, cancel: () => {} };
    }
    const compressing = plan.action === 'compress';
    const done = this.session.api
      .uploadMedia(
        { file, scopeKind: scope.kind, scopeId: scope.id, ...(alt ? { alt } : {}) },
        ({ sent, total }) => {
          if (sent >= total) state.set({ phase: 'processing', compressing });
          else state.set({ phase: 'uploading', sent, total, fraction: total > 0 ? sent / total : 0 });
        },
        token,
      )
      .then((media) => {
        if (media.status === 'failed') throw new ApiClientError('UnsupportedMedia', media.error || 'That file could not be processed.', 200);
        state.set({ phase: 'ready', media });
        return media;
      })
      .catch((error: unknown) => {
        if (isApiError(error, 'Cancelled')) state.set({ phase: 'cancelled' });
        else state.set({ phase: 'failed', error: error instanceof Error ? error.message : 'The upload failed.' });
        throw error;
      });
    // The caller may only watch `state`; an unobserved rejection must not crash the runtime.
    done.catch(() => {});
    return { file: meta, plan, state: { subscribe: state.subscribe }, done, cancel };
  }

  /** Media info, for polling one that is still processing. */
  info(id: string): Promise<MediaInfo> {
    return this.session.api.call('GET /api/media/:id', { params: { id } });
  }

  /**
   * A store of a function that makes media URLs loadable: absolute, and on bearer-token platforms
   * with the short-lived media token appended. It updates whenever the token is refreshed.
   */
  get src(): Readable<(url: string) => string> {
    return derived(this.session.me, (me) => (url: string) => this.withToken(url, me?.mediaToken ?? ''));
  }

  /** The URL of a media item (or its thumbnail) by ID, for the current token. */
  url(id: string, thumb = false): string {
    const me = this.session.current.status === 'signedIn' ? this.session.current.me : null;
    return this.withToken(this.session.api.url(thumb ? RAW_PATHS.mediaThumb(id) : RAW_PATHS.media(id)), me?.mediaToken ?? '');
  }

  /** The proxied URL of an embed's preview image. Clients never fetch third-party images directly. */
  embedImageUrl(imageUrl: string): string {
    return this.session.api.url(RAW_PATHS.embedImage(imageUrl));
  }

  private withToken(url: string, mediaToken: string): string {
    if (!url) return url;
    const absolute = url.startsWith('/') ? this.session.api.url(url) : url;
    if (this.session.api.mode !== 'bearer' || !mediaToken) return absolute;
    if (!absolute.startsWith(`${this.session.api.baseUrl}/media/`) && !absolute.startsWith(`${this.session.api.baseUrl}/api/embed/image`)) return absolute;
    return `${absolute}${absolute.includes('?') ? '&' : '?'}t=${encodeURIComponent(mediaToken)}`;
  }
}

export { formatBytes, mediaKindForMime };
