/** Who runs this server, for its pages: Onion DAO, or null on a self-hosted install. */

import { error, redirect } from '@sveltejs/kit';
import { ONION_DAO, type Operator } from '#lib/platform/operator.ts';
import { publicUrl, selfHosted } from './config.ts';

export const operator: Operator | null = selfHosted ? null : ONION_DAO;

/**
 * For the `load` of /terms and /privacy: they are the platform's pages, so a community's host sends
 * the browser there, and a self-hosted server has none.
 */
export function operatorPage(event: { locals: App.Locals; url: URL }): Operator {
	if (!operator) error(404, 'Not found');
	if (event.locals.site.kind !== 'platform') redirect(307, `${publicUrl}${event.url.pathname}`, { external: true });
	return operator;
}

/** The end of a sentence that tells someone to ask: "Ask <whoever>". */
export const askWhom = operator ? `write to ${operator.support}` : 'ask whoever runs this server';
