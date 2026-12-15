// See https://svelte.dev/docs/kit/types#app.d.ts
import type { Site } from '@dogpark/communities';
import type { SessionUser } from '#lib/server/core/types.ts';

declare global {
	namespace App {
		interface Locals {
			/** What the request's host is: the platform or a community. Set once by `hooks.server.ts`. */
			site: Exclude<Site, { kind: 'unknown' }>;
			/** That host, lowercase and without a port: what sessions and hand-off codes are bound to. */
			host: string;
			/** The signed-in account on this host, or null. */
			user: SessionUser | null;
		}
		interface PageData {
			/** The signed-in account, or null. From the root layout, so every page has it. */
			user: SessionUser | null;
		}
	}
}

export {};
