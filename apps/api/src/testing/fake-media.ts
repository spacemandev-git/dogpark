/**
 * A `MediaService` for route tests. Uploads are media rows a test adds with `upload`; `refsFor`
 * applies the rules the contract states (ready, unencrypted, owned by the caller, in the scope).
 */

import type { MediaKind, MediaRef } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/stdb';
import type { MediaScope, MediaService } from '../context.ts';
import { ApiError } from '../errors.ts';

export interface FakeMedia extends MediaService {
  upload(input: { ownerDid: string; scope: MediaScope; kind?: MediaKind; status?: 'ready' | 'processing' }): Promise<string>;
}

export function createFakeMedia(index: ServiceIndex, publicUrl: string): FakeMedia {
  let next = 1;
  return {
    async upload({ ownerDid, scope, kind = 'image', status = 'ready' }) {
      const id = `m${next++}`;
      await index.putMedia({
        id,
        ownerDid,
        scopeKind: scope.kind,
        scopeId: scope.id,
        kind,
        mime: kind === 'image' ? 'image/webp' : 'application/pdf',
        size: 1234,
        width: kind === 'image' ? 640 : 0,
        height: kind === 'image' ? 480 : 0,
        durationMs: 0,
        name: `${id}.bin`,
        status,
        error: '',
        encrypted: false,
        storageKey: id,
        thumbKey: '',
        sha256: 'ab'.repeat(32),
        compressed: false,
        createdAt: 0,
        alt: '',
      });
      return id;
    },
    refsFor(ids, ownerDid, scope): MediaRef[] {
      return ids.map((id) => {
        const row = index.getMedia(id);
        if (!row || row.ownerDid !== ownerDid || row.scopeKind !== scope.kind || row.scopeId !== scope.id) {
          throw new ApiError('InvalidRequest', 'One of the attachments could not be found.');
        }
        if (row.status !== 'ready' || row.encrypted) throw new ApiError('InvalidRequest', 'One of the attachments is not ready yet.');
        return { id: row.id, kind: row.kind as MediaKind, mime: row.mime, size: row.size, sha256: row.sha256, width: row.width, height: row.height };
      });
    },
    url: (id) => (id ? `${publicUrl}/media/${encodeURIComponent(id)}` : ''),
    thumbUrl: (id) => (id ? `${publicUrl}/media/${encodeURIComponent(id)}/thumb` : ''),
    tokenFor: (did) => `media-token-for-${encodeURIComponent(did)}`,
    didFromToken: (token) => (token.startsWith('media-token-for-') ? decodeURIComponent(token.slice('media-token-for-'.length)) : null),
    async remove(ids) {
      for (const id of ids) await index.deleteMedia(id);
    },
  };
}
