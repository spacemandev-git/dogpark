/**
 * What the site's atproto sign-in asks a member's PDS for so that the social space can act for
 * them, and how to tell from the scope a PDS actually granted whether it did. Written once here so
 * the webapp's client metadata, its sign-in and the API all read the same list.
 *
 * `space.dogpark.authFull` covers a member's posts, comments, messages and profile record;
 * `org.atgrp.authParticipate` (the group host's set) their own place in groups: asking to join,
 * leaving, confirming, their inbox, reports. A permission set may only name methods under its own
 * NSID prefix, so the group host's admin methods are listed one by one.
 */

import { NSID } from './constants.ts';

/**
 * Group-host methods the social space calls through a member's PDS beyond what `authParticipate`
 * holds: an admin's actions, and `redeemAdmission`, with which a member takes the site's word to
 * the closed host the first time they start a group (`api/src/atproto/admission.ts`).
 * Adding one changes the scope string: a member whose grant predates it reads as `consent` until
 * they sign in again.
 */
export const SOCIAL_ADMIN_RPC = [
  'org.atgrp.internal.createGroup',
  'org.atgrp.internal.redeemAdmission',
  'org.atgrp.internal.deleteGroup',
  'org.atgrp.internal.getGroup',
  'org.atgrp.internal.getGroupAuth',
  'org.atgrp.internal.listInvites',
  // A founder gives a community's home group its host as handle (`setGroupHandle`); without it
  // the PDS refuses the token and no community ever gets past `group_created`.
  'org.atgrp.internal.updateGroupHandle',
  'org.atgrp.listJoinRequests',
  'org.atgrp.denyJoinRequest',
  'org.atgrp.mod.querySubjects',
  'org.atgrp.mod.updateSubject',
] as const;

const PARTICIPATE = 'org.atgrp.authParticipate';

/** The social scopes, one per entry, without `atproto` (the sign-in scope already starts with it). */
export const SOCIAL_SCOPES: readonly string[] = [
  `include:${NSID.authFull}`,
  `include:${PARTICIPATE}`,
  ...SOCIAL_ADMIN_RPC.map((lxm) => `rpc:${lxm}?aud=*`),
];

/** `SOCIAL_SCOPES` as one space-separated string, to append to a scope. */
export const SOCIAL_SCOPE = SOCIAL_SCOPES.join(' ');

const NSID_IN = /[a-z][a-z0-9-]*(?:\.[a-zA-Z0-9-]+){2,}/g;

/** The `lxm`s and `aud` of one `rpc` scope, in either spelling (`rpc:<lxm>?aud=…` or `rpc?lxm=…&aud=…`). */
function rpcGrant(token: string): { lxms: string[]; aud: string | null } | null {
  const [resource = '', query = ''] = token.split('?', 2);
  if (resource !== 'rpc' && !resource.startsWith('rpc:')) return null;
  const params = new URLSearchParams(query);
  const lxms = params.getAll('lxm');
  if (resource.startsWith('rpc:')) lxms.push(resource.slice(4));
  return { lxms, aud: params.get('aud') };
}

/**
 * Whether a granted scope carries what the social space needs. A PDS hands back permission sets
 * expanded into the permissions they name (`include:space.dogpark.authFull` becomes `space:…` and
 * `repo:…` scopes), so a set counts as granted when the scope still names it, or names something
 * under its namespace; every admin method must be granted for any audience.
 */
export function grantsSocial(granted: string): boolean {
  const tokens = granted.split(/\s+/).filter(Boolean);
  const anyAudience = new Set<string>();
  const named = new Set<string>();
  for (const token of tokens) {
    const rpc = rpcGrant(token);
    if (rpc && rpc.aud === '*') for (const lxm of rpc.lxms) anyAudience.add(lxm);
    for (const nsid of token.match(NSID_IN) ?? []) named.add(nsid);
  }
  if (!SOCIAL_ADMIN_RPC.every((lxm) => anyAudience.has(lxm))) return false;
  const admin = new Set<string>(SOCIAL_ADMIN_RPC);
  const full = [...named].some((nsid) => nsid === NSID.authFull || nsid.startsWith('space.dogpark.'));
  const participate = [...named].some((nsid) => nsid === PARTICIPATE || (nsid.startsWith('org.atgrp.') && !admin.has(nsid)));
  return full && participate;
}
