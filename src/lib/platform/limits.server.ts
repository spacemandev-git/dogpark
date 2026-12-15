/**
 * What every community on this deployment gets, as data for a page's load: its limits, what is
 * never limited, how many communities one person may start, and when people are warned. The one
 * place the platform's pages read these from packages/communities.
 */

import { COMMUNITIES_PER_PERSON, limitsFor, NEVER_LIMITED, PERSONAL_STORAGE_BYTES, WARNING_RATIO } from '@dogpark/communities';
import { selfHosted } from '#lib/server/config.ts';

export function communityLimits() {
	return {
		limits: limitsFor({}, selfHosted),
		neverLimited: [...NEVER_LIMITED],
		perPerson: COMMUNITIES_PER_PERSON,
		personalStorageBytes: selfHosted ? null : PERSONAL_STORAGE_BYTES,
		warningRatio: WARNING_RATIO
	};
}

export type CommunityLimitsInfo = ReturnType<typeof communityLimits>;
