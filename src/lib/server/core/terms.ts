/** The one write of the terms. What they are and who is asked: `../terms.ts`. */

import type { Db } from '../db/client.ts';

/** Records the acceptance. Accepting the same version twice keeps the first date. */
export async function acceptTerms(db: Db, accountId: string, version: string): Promise<void> {
	await db`
		UPDATE accounts SET terms_version = ${version}, terms_accepted_at = now(), updated_at = now()
		WHERE id = ${accountId} AND terms_version IS DISTINCT FROM ${version}
	`;
}
