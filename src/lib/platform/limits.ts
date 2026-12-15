/**
 * The words the platform's pages use for a community's limits. The numbers come from
 * packages/communities through a page's load (`limits.server.ts`), never typed here: change a limit
 * there and every page follows. Types only are imported, because the package's runtime code is for
 * the server.
 */

import type { LimitName, NEVER_LIMITED } from '@dogpark/communities';

export type NeverLimited = (typeof NEVER_LIMITED)[number];

/** `5 GB`, `100 MB`. Binary units, as the limits are set. */
export function bytes(n: number): string {
	const GB = 1024 ** 3;
	const MB = 1024 ** 2;
	if (n >= GB) return `${Number((n / GB).toFixed(n % GB === 0 ? 0 : 1))} GB`;
	if (n >= MB) return `${Number((n / MB).toFixed(n % MB === 0 ? 0 : 1))} MB`;
	if (n >= 1024) return `${Math.round(n / 1024)} KB`;
	return `${n} bytes`;
}

export const LIMIT_LABELS: Record<LimitName, string> = {
	members: 'Members',
	groups: 'Groups',
	storageBytes: 'Photos, video and files',
	uploadBytes: 'Largest single upload',
	customDomains: 'Your own domain'
};

/** A limit as a person reads it. `null` is no limit. */
export function limitText(name: LimitName, value: number | null): string {
	if (value === null) return 'No limit';
	switch (name) {
		case 'members':
		case 'groups':
			return `Up to ${value.toLocaleString('en-US')}`;
		case 'storageBytes':
		case 'uploadBytes':
			return bytes(value);
		case 'customDomains':
			return value === 0 ? 'None' : value === 1 ? 'One' : `Up to ${value}`;
	}
}

/** What `NEVER_LIMITED` means, in words. Typed so that a new entry there fails the build here. */
export const NEVER_LIMITED_TEXT: Record<NeverLimited, { title: string; detail: string }> = {
	history: { title: 'History', detail: 'Old posts, messages and events stay readable.' },
	encryptedChat: { title: 'Encrypted chat', detail: 'Private messages are end-to-end encrypted, as many as you like.' },
	push: { title: 'Notifications', detail: 'Push notifications to phones and computers.' },
	rsvpsAndCheckIn: { title: 'RSVPs and check-in', detail: 'Tickets, RSVPs and checking people in at the door.' },
	addingOutsideGroups: { title: 'Adding outside groups', detail: 'Members can add groups from other communities to your app.' }
};
