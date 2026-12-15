/**
 * Counts media bytes sent, per community and day, for the owner's costs: every media view streams
 * through our server, and outbound traffic is billed. The media routes report each finished or
 * cancelled download (`MediaTraffic` in packages/api); this adds in memory and writes the sums
 * about once a minute and at shutdown, so a download never waits on the database and counting
 * can never fail one.
 *
 * Group files count to the community that owns the group; chat files to "Private chats"; the rest
 * (profile pictures, groups of no community here) to "Other".
 */

import type { MediaTraffic } from '@dogpark/api';
import type { Db } from '../db/client.ts';
import { dayOf } from './stats.ts';

export interface TrafficCounter extends MediaTraffic {
	/** Writes what was counted. A failed write keeps the sums for the next try. */
	flush(): Promise<void>;
	start(): void;
	/** Stops the timer and writes what is left. */
	stop(): Promise<void>;
}

const CHAT = 'chat';
const OTHER = 'other';

export function createTrafficCounter(options: {
	db: Db;
	/** The community a group belongs to, from memory. */
	communityOf(groupDid: string): string | null;
	now?: () => number;
	everyMs?: number;
}): TrafficCounter {
	const now = options.now ?? Date.now;
	// `<day>|<community id, or chat, or other>` -> bytes
	let pending = new Map<string, number>();
	let timer: ReturnType<typeof setInterval> | null = null;
	let writing: Promise<void> = Promise.resolve();

	function add(key: string, bytes: number) {
		pending.set(key, (pending.get(key) ?? 0) + bytes);
	}

	/** Takes each sum out of `batch` once it is written, so a failure halfway is not counted twice. */
	async function write(batch: Map<string, number>): Promise<void> {
		const community: { day: string; id: string; bytes: number }[] = [];
		const platform = new Map<string, { chat: number; other: number }>();
		for (const [key, bytes] of batch) {
			const [day, who] = key.split('|') as [string, string];
			if (who === CHAT || who === OTHER) {
				const p = platform.get(day) ?? { chat: 0, other: 0 };
				p[who] += bytes;
				platform.set(day, p);
			} else {
				community.push({ day, id: who, bytes });
			}
		}
		const db = options.db;
		if (community.length > 0) {
			await db`
				INSERT INTO community_stats (day, community_id, sent_bytes)
				SELECT * FROM unnest(${community.map((c) => c.day)}::date[], ${community.map((c) => c.id)}::uuid[], ${community.map((c) => c.bytes)}::float8[])
				ON CONFLICT (day, community_id) DO UPDATE SET sent_bytes = community_stats.sent_bytes + EXCLUDED.sent_bytes
			`;
			for (const c of community) batch.delete(`${c.day}|${c.id}`);
		}
		for (const [day, p] of platform) {
			await db`
				INSERT INTO platform_stats (day, chat_sent_bytes, other_sent_bytes) VALUES (${day}, ${p.chat}, ${p.other})
				ON CONFLICT (day) DO UPDATE SET
					chat_sent_bytes = platform_stats.chat_sent_bytes + EXCLUDED.chat_sent_bytes,
					other_sent_bytes = platform_stats.other_sent_bytes + EXCLUDED.other_sent_bytes
			`;
			batch.delete(`${day}|${CHAT}`);
			batch.delete(`${day}|${OTHER}`);
		}
	}

	function flush(): Promise<void> {
		// One write at a time, so a slow one is never counted twice by the next.
		writing = writing.then(async () => {
			if (pending.size === 0) return;
			const batch = pending;
			pending = new Map();
			try {
				await write(batch);
			} catch (error) {
				for (const [key, bytes] of batch) add(key, bytes);
				console.warn('[traffic] could not write media traffic; kept for the next try:', error instanceof Error ? error.message : String(error));
			}
		});
		return writing;
	}

	return {
		sent(row, bytes) {
			if (!(bytes > 0)) return;
			try {
				let who = OTHER;
				if (row.scopeKind === 'chat') who = CHAT;
				else if (row.scopeKind === 'group') who = options.communityOf(row.scopeId) ?? OTHER;
				add(`${dayOf(now())}|${who}`, bytes);
			} catch {
				// Counting must never break a download.
			}
		},
		flush,
		start() {
			if (timer) return;
			timer = setInterval(() => void flush(), options.everyMs ?? 60_000);
			(timer as { unref?: () => void }).unref?.();
		},
		async stop() {
			if (timer) clearInterval(timer);
			timer = null;
			await flush();
		}
	};
}
