/** Sample values the gallery needs beyond the fixtures: in-flight uploads, failed states, viewer variants. */

import { BUILTIN_ROLES } from '@dogpark/shared';
import type { GroupRow } from '@dogpark/index';
import { EMBED_LINK } from '../fixtures/index.ts';
import { groupView } from '../fixtures/views.ts';
import { previewComposer } from './preview.svelte.ts';
import type { GroupView, Upload } from '../types.ts';
import { fx } from '../fixtures/media/index.ts';

const MB = 1024 * 1024;

export const SAMPLE_UPLOADS: Upload[] = [
  { localId: 's1', name: 'walk-group.jpg', kind: 'image', size: 3.2 * MB, status: 'ready', progress: 1, previewUrl: fx('park'), mediaId: 'm1' },
  { localId: 's2', name: 'river-sunrise.heic', kind: 'image', size: 6.8 * MB, status: 'uploading', progress: 0.45, previewUrl: fx('river') },
  { localId: 's3', name: 'pack-walk.mov', kind: 'video', size: 148 * MB, status: 'compressing', progress: 1 },
  { localId: 's4', name: 'Leash-training-notes.pdf', kind: 'file', size: 420_000, status: 'ready', progress: 1, mediaId: 'm4' },
  { localId: 's5', name: 'band-practice.wav', kind: 'audio', size: 61 * MB, status: 'failed', progress: 0, error: "Couldn't upload this file. Check your connection and try again." },
];

export const composerWithUploads = () => previewComposer({ uploads: SAMPLE_UPLOADS.map((u) => ({ ...u })), embed: EMBED_LINK });
export const composerWithError = () => previewComposer({ error: "Your post wasn't sent. Check your connection and try again." });
export const composerSubmitting = () => previewComposer({ submitting: true });

/** The same group seen by an ordinary member: no powers. */
export const asMember = (g: GroupRow): GroupView => groupView(g, { roleIds: [BUILTIN_ROLES.member], powers: [] });
/** As a moderator: moderate and manageMembers. */
export const asModerator = (g: GroupRow): GroupView => groupView(g, { roleIds: ['moderator'], powers: ['moderate', 'manageMembers'] });
/** A plain member, whatever the fixtures say about this group, for showing the area against the viewer's location. */
export const asPlainMember = (g: GroupRow): GroupView => groupView(g, { status: 'member', roleIds: [BUILTIN_ROLES.member], powers: [] });
export const asStatus = (g: GroupRow, status: GroupView['status']): GroupView => groupView(g, { status, roleIds: [], powers: [] });
