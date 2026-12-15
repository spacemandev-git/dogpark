/**
 * Who provides the hosted Dog Park: the name on its pages, its terms and its support address.
 *
 * Pages read it from `page.data.operator` (the root layout), which is null on a self-hosted
 * install: that server is somebody else's, so Onion DAO's name, terms and inbox must not be on it.
 * Only `#lib/server/operator.ts` imports `ONION_DAO`; everything else imports the type.
 */

export interface Operator {
	name: string;
	url: string;
	/** Where people write for help, appeals and copyright notices. */
	support: string;
	/**
	 * The terms now in force: the date at the top of /terms. Changing it asks everyone to accept
	 * again at their next sign-in, so a typo or a clearer sentence does not change it.
	 */
	terms: string;
}

export const ONION_DAO: Operator = {
	name: 'Onion DAO',
	url: 'https://oniondao.dev',
	support: 'support@oniondao.dev',
	terms: '2026-12-15'
};

/** The software, under the MIT license. The same on every install. */
export const SOURCE_URL = 'https://github.com/spacemandev-git/dogpark';

/** "December 15, 2026" for a terms version. */
export function termsDate(version: string): string {
	return new Date(`${version}T12:00:00Z`).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
}
