/**
 * The message to show a person when something fails. Errors from the social client (`ApiClientError`,
 * `ChatError`) already carry a message written for the person; anything else gets a plain fallback
 * rather than a developer's text.
 *
 * A community limit (`LimitReached`) gets a message of its own (`limitNotice`): what is full, that
 * nothing already there is lost, and either where to see the community's usage (for those who run
 * it) or to ask them (for everyone else).
 */
import { ChatError, isApiError } from '@dogpark/client';
import type { LimitDetails } from '@dogpark/shared';
import { currentCommunity } from './community.svelte.ts';
import { communitySettingsUrl } from './site.ts';

type LimitName = LimitDetails['name'];
const LIMIT_NAMES: ReadonlySet<LimitName> = new Set<LimitName>(['members', 'groups', 'storageBytes', 'uploadBytes', 'customDomains']);

export interface LimitNotice {
  /** One sentence: what is full. */
  title: string;
  /** What still works, and what to do. */
  body: string;
  /** For those who run the community: its settings page on the platform, where usage is shown. */
  link: { href: string; label: string } | null;
}

/** Which limit a `LimitReached` names, when it is one of a community's (`details.limit`). */
function limitNameOf(error: unknown): LimitName | null {
  if (!isApiError(error, 'LimitReached')) return null;
  const name = error.details?.limit?.name;
  return name !== undefined && LIMIT_NAMES.has(name) ? name : null;
}

/** Who runs the community is read lazily, so this file has no cycle with the community data. */
let runsCommunity: () => boolean = () => false;
export function setRunsCommunity(read: () => boolean): void {
  runsCommunity = read;
}

/** The notice for a limit that was met, or null for any other error. */
export function limitNotice(error: unknown, runs = runsCommunity()): LimitNotice | null {
  const name = limitNameOf(error);
  if (!name) return null;
  const site = currentCommunity();
  const community = site?.name ?? 'This community';
  const what: Record<LimitName, { title: string; paused: string }> = {
    members: { title: `${community} is not taking new members right now.`, paused: 'Everyone already in keeps everything; only new members wait.' },
    groups: { title: `${community} cannot start more groups right now.`, paused: 'Every group that is there stays as it is; only new groups wait.' },
    storageBytes: { title: `${community} has used all its room for files.`, paused: 'Nothing already shared is lost, and posts without files still work; only new files wait.' },
    uploadBytes: { title: `That file is larger than ${community} accepts.`, paused: 'Choose a smaller file, or share a link to it instead. Nothing else is affected.' },
    customDomains: { title: `${community} cannot add another address right now.`, paused: 'Its addresses that work keep working.' },
  };
  const { title, paused } = what[name];
  if (runs && site && name !== 'uploadBytes') {
    return { title, body: `${paused} You run ${community}: its settings page shows what it uses.`, link: { href: communitySettingsUrl(site), label: `${community} settings` } };
  }
  const ask = name === 'uploadBytes' ? '' : ` If you need more, ask the people who run ${community}.`;
  return { title, body: `${paused}${ask}`, link: null };
}

export function messageOf(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const limit = limitNotice(error);
  // Plain text has no link: those who run the community are pointed at their page in the app,
  // which links to the community's settings.
  if (limit) return limit.link ? `${limit.title} ${limit.body.replace(/ You run .*$/, '')} You run ${currentCommunity()?.name ?? 'it'}: “Run ${currentCommunity()?.name ?? 'the community'}” has a link to what it uses.` : `${limit.title} ${limit.body}`;
  if (isApiError(error) || error instanceof ChatError) return error.message || fallback;
  return fallback;
}
