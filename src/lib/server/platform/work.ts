/**
 * The platform's background work, on one scheduler (`scheduler.ts`), started by `hooks.server.ts`'s
 * `init` and stopped at shutdown:
 *
 * - provisioning: communities still being made are tried again, with a growing pause after each failure;
 * - domains: verified custom domains are checked again (the service spaces each one 6 hours apart);
 * - certificates: those still pending are asked about, those no longer needed are given up, and
 *   where domains must point is read again;
 * - housekeeping: expired site sessions, hand-off codes and old requests for an account are deleted.
 * - stats: today's usage counts for the owner's dashboard (`stats.ts`), hourly.
 * - member handles: those of people who left their community are given up (after 20 minutes out).
 *
 * One per process, kept on `globalThis` so a dev server's reload stops the old one before
 * starting another.
 */

import { building } from '$app/env';
import { deleteExpired } from '../core/sessions.ts';
import { sql } from '../db/index.ts';
import { deleteOldRequests } from '../signup/requests.ts';
import { certificatesConfig } from '../config.ts';
import { communitiesReady } from '../site.ts';
import { domains, domainTarget, provisioner } from './index.ts';
import { createScheduler, failureText, type Job, type Scheduler } from './scheduler.ts';
import { recordStats } from './stats.ts';

const MINUTE = 60_000;

const log = (line: string, fields?: Record<string, unknown>) => console.error(line, fields ?? '');

/** After a failed try, the next waits 1, 2, 4 … minutes, at most an hour. */
const retryAt = new Map<string, { failures: number; at: number }>();

async function sweepProvisioning(): Promise<void> {
	const p = provisioner();
	const now = Date.now();
	for (const id of p.pending()) {
		const wait = retryAt.get(id);
		if (wait && wait.at > now) continue;
		try {
			const result = await p.advance(id);
			if (result.state === 'failed') {
				const failures = (wait?.failures ?? 0) + 1;
				retryAt.set(id, { failures, at: Date.now() + Math.min(60, 2 ** (failures - 1)) * MINUTE });
			} else {
				retryAt.delete(id);
			}
		} catch (error) {
			// A community removed meanwhile, or the database: the next sweep sees.
			log('communities: provisioning sweep could not try one', { id, error: failureText(error) });
		}
	}
}

async function refreshCertificates(): Promise<void> {
	const d = domains();
	await d.releaseCertificates();
	await domainTarget()?.load();
	const service = await communitiesReady();
	for (const c of service.all()) {
		for (const domain of service.core.domains(c.id)) {
			if (domain.status !== 'verified' || domain.certStatus === 'issued') continue;
			try {
				await d.refreshCertificate(domain.id);
			} catch (error) {
				log('communities: certificate refresh failed', { host: domain.host, error: failureText(error) });
			}
		}
	}
}

function jobs(): Job[] {
	const list: Job[] = [
		{ name: 'provisioning', everyMs: MINUTE, firstAfterMs: 15_000, run: sweepProvisioning },
		{ name: 'housekeeping', everyMs: 60 * MINUTE, firstAfterMs: 2 * MINUTE, run: async () => void (await Promise.all([deleteExpired(sql), deleteOldRequests(sql), (await communitiesReady()).forgetOldMakers()])) },
		{ name: 'stats', everyMs: 60 * MINUTE, firstAfterMs: MINUTE, run: async () => recordStats(sql, (await communitiesReady()).all()) },
		// A member handle is a member's: someone who left loses theirs after a grace period (`releaseFormerMembersHandles`).
		{ name: 'member-handles', everyMs: 10 * MINUTE, firstAfterMs: 5 * MINUTE, run: async () => void (await communitiesReady()).releaseFormerMembersHandles() }
	];
	if (certificatesConfig) {
		list.push(
			{ name: 'domains', everyMs: 30 * MINUTE, firstAfterMs: 3 * MINUTE, run: () => domains().recheck() },
			{ name: 'certificates', everyMs: 10 * MINUTE, firstAfterMs: 20_000, run: refreshCertificates }
		);
	}
	return list;
}

const SLOT = Symbol.for('dogpark.platform.work');
type Slot = { scheduler: Scheduler | null };
const slot: Slot = ((globalThis as Record<symbol, unknown>)[SLOT] as Slot | undefined) ?? { scheduler: null };
(globalThis as Record<symbol, unknown>)[SLOT] = slot;

/** Starts the background work once per process. A second call (a dev reload) replaces the first. */
export function startPlatformWork(): void {
	if (building) return;
	const previous = slot.scheduler;
	if (previous) void previous.stop(0);
	slot.scheduler = createScheduler({ jobs: jobs(), log });
	slot.scheduler.start();
}

/** Stops the timers and waits a little for runs under way. `hooks.server.ts` calls it at shutdown. */
export async function stopPlatformWork(): Promise<void> {
	const current = slot.scheduler;
	slot.scheduler = null;
	await current?.stop();
}
