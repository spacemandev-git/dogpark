/**
 * Glue between the admin form actions and `actions.ts`: reading fields, and turning a refusal into
 * a `fail()` the page shows next to the form it came from.
 */

import { fail } from '@sveltejs/kit';
import { AdminActionError } from './actions.ts';

/** What every admin action returns to its page as `form`. */
export interface ActionOutcome {
	/** Which form this answers, so the page puts the message beside the right one. */
	action: string;
	ok: boolean;
	message: string;
	/** On a refusal, what was typed, so the form can be shown again without retyping it. */
	values?: Record<string, string>;
}

const MAX_FIELD = 5000;

export function field(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === 'string' ? value.slice(0, MAX_FIELD) : '';
}

/** A whole number typed into a form, or NaN. Commas and spaces people type are allowed. */
export function wholeNumber(form: FormData, name: string): number {
	const text = field(form, name).replace(/[\s,_]/g, '');
	return /^\d{1,9}$/.test(text) ? Number(text) : Number.NaN;
}

/** The named text fields of a form, to hand back with a refusal. */
export function echo(form: FormData, names: string[]): Record<string, string> {
	return Object.fromEntries(names.map((name) => [name, field(form, name)]));
}

/**
 * Runs one admin action. A refusal (`AdminActionError`) becomes a 400 with its
 * message (and `values`, what was typed); anything else is a real error and is rethrown.
 */
export async function runAction(action: string, fn: () => Promise<string>, values?: Record<string, string>) {
	try {
		const message = await fn();
		return { action, ok: true, message } satisfies ActionOutcome;
	} catch (err) {
		if (err instanceof AdminActionError) {
			const status = err.code === 'not_found' ? 404 : 400;
			return fail(status, { action, ok: false, message: err.message, values } satisfies ActionOutcome);
		}
		throw err;
	}
}
