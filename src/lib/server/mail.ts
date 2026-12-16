/**
 * Mail this site sends itself, through Resend: that a request for an account was approved, and to
 * the operator that one is waiting. Account mail (confirming an address, a new password) is the
 * PDS's own. With no `RESEND_API_KEY` nothing is sent, and pages do not promise that it will be.
 */

import { MAIL_FROM, RESEND_API_KEY } from '$app/env/private';

export const mailConfigured = RESEND_API_KEY !== '' && MAIL_FROM !== '';

/** Plain text. False when it was not taken; who it was for is never logged. */
export async function sendMail(message: { to: string; subject: string; text: string }): Promise<boolean> {
	if (!mailConfigured) return false;
	try {
		const res = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: { authorization: `Bearer ${RESEND_API_KEY}`, 'content-type': 'application/json' },
			body: JSON.stringify({ from: MAIL_FROM, to: [message.to], subject: message.subject.replace(/\s+/g, ' '), text: message.text }),
			signal: AbortSignal.timeout(10_000)
		});
		if (!res.ok) console.error('[mail] Resend refused a message', res.status);
		return res.ok;
	} catch (error) {
		console.error('[mail] Resend could not be reached', error instanceof Error ? error.name : 'error');
		return false;
	}
}
