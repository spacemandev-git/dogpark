/**
 * /admin/federation's blocks, each with its audit row: of one person (by DID), or of everyone whose
 * account server is one host. The block itself is the running home's (which also ends sessions) or
 * the store's alone; this adds who did it.
 */

import type { Db } from '../db/client.ts';
import { recordAudit } from '../core/audit.ts';

/** What makes and lifts a block. `host` is already a checked host (`deploymentHost`). */
export interface Blocks {
	blockPerson(did: string, by: string): Promise<void>;
	unblockPerson(did: string): Promise<void>;
	blockHost(host: string, by: string): Promise<void>;
	unblockHost(host: string): Promise<void>;
}

/** Their account here, if they have one, so the audit row shows on its page too. */
async function accountOf(db: Db, did: string): Promise<string | null> {
	const [row] = await db<{ id: string }[]>`SELECT id FROM accounts WHERE did = ${did}`;
	return row?.id ?? null;
}

export async function blockPerson(db: Db, blocks: Blocks, input: { actorId: string; did: string }): Promise<void> {
	await blocks.blockPerson(input.did, input.actorId);
	await recordAudit(db, { actorId: input.actorId, action: 'federation.block', targetAccountId: await accountOf(db, input.did), detail: { did: input.did } });
}

export async function unblockPerson(db: Db, blocks: Blocks, input: { actorId: string; did: string }): Promise<void> {
	await blocks.unblockPerson(input.did);
	await recordAudit(db, { actorId: input.actorId, action: 'federation.unblock', targetAccountId: await accountOf(db, input.did), detail: { did: input.did } });
}

export async function blockHost(db: Db, blocks: Blocks, input: { actorId: string; host: string }): Promise<void> {
	await blocks.blockHost(input.host, input.actorId);
	await recordAudit(db, { actorId: input.actorId, action: 'federation.block-host', detail: { host: input.host } });
}

export async function unblockHost(db: Db, blocks: Blocks, input: { actorId: string; host: string }): Promise<void> {
	await blocks.unblockHost(input.host);
	await recordAudit(db, { actorId: input.actorId, action: 'federation.unblock-host', detail: { host: input.host } });
}
