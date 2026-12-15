/**
 * One line for the sign-in routes: an account was just made by a sign-in heading to `host`, so the
 * community there gets one more new account today (`stats.ts`). Sign-ups on the platform's own
 * host count to no community. Only the count is kept; nothing records who signed up where.
 */

import { sql } from '../db/index.ts';
import { communities } from '../site.ts';
import { countNewAccount } from './stats.ts';

export function countSignUp(host: string): void {
	const site = communities().siteFor(host);
	if (site.kind === 'community') void countNewAccount(sql, site.community.id);
}
