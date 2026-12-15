/**
 * What the social API may say about a person from the accounts table:
 * - who people search may show (`findable`): every account but a suspended one;
 * - whether their name and bio go into their public `space.dogpark.profile` record (`listed`):
 *   the same rule, since /account says plainly that name, bio and picture are public.
 * There is no public member directory, so no `memberPage`.
 *
 * The API asks synchronously, so the suspended set is held in memory and read again every
 * `DIRECTORY_REFRESH_MS`, and at once after a suspension (`refresh`). Until the first read has
 * finished nobody is findable and `listed` answers null (not known), so nothing is published or
 * removed on a guess.
 */

import type { PeopleDirectory } from '@dogpark/api';
import type { Db } from '#lib/server/db/client.ts';

export const DIRECTORY_REFRESH_MS = 60_000;

export async function suspendedDids(db: Db): Promise<Set<string>> {
	const rows = await db<{ did: string }[]>`SELECT did FROM accounts WHERE is_suspended`;
	return new Set(rows.map((r) => r.did));
}

export interface LiveDirectory extends PeopleDirectory {
	listed(did: string): boolean | null;
	/** Reads again now, without waiting for the timer. */
	refresh(): Promise<void>;
	stop(): void;
}

export function createDirectory(db: Db, options: { refreshMs?: number } = {}): LiveDirectory {
	let suspended: Set<string> | null = null;
	let running: Promise<void> | null = null;
	const refresh = () => {
		running ??= suspendedDids(db)
			.then((set) => {
				suspended = set;
			})
			.catch((error: unknown) => {
				// The last answer stays; the next tick tries again.
				console.warn('[social] could not read suspended accounts:', error instanceof Error ? error.message : String(error));
			})
			.finally(() => {
				running = null;
			});
		return running;
	};
	void refresh();
	const timer = setInterval(() => void refresh(), options.refreshMs ?? DIRECTORY_REFRESH_MS);
	// Never what keeps a process (a test, a script) alive.
	(timer as { unref?: () => void }).unref?.();
	return {
		findable: (did) => suspended !== null && !suspended.has(did),
		listed: (did) => (suspended === null ? null : !suspended.has(did)),
		refresh,
		stop: () => clearInterval(timer)
	};
}
