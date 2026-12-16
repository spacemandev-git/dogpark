/**
 * One plain sentence for an `admin_audit` row, for the audit log and an account's page. The raw
 * detail is shown beside it, so this only has to be right, not complete.
 */

import { countryName } from '#lib/platform/countries.ts';

const n = (value: unknown) => (typeof value === 'number' ? value.toLocaleString('en-US') : '?');
const s = (value: unknown) => (typeof value === 'string' && value ? value : null);

export function describeAudit(action: string, detail: Record<string, unknown>): string {
	const reason = s(detail.reason);
	const withReason = (text: string) => (reason ? `${text}. Reason: ${reason}` : text);
	switch (action) {
		case 'admin.bootstrap':
			return detail.via === 'did' ? 'Made a site admin at sign-in: their DID is in SITE_ADMIN_DIDS' : 'Made a site admin at sign-in: their confirmed email is in ADMIN_EMAILS';
		case 'admin.remove':
			return 'No longer a site admin, from this sign-in: neither SITE_ADMIN_DIDS nor a trusted email in ADMIN_EMAILS names them';
		case 'federation.block':
			return `Blocked ${s(detail.did) ?? '?'} from groups here and from signing in`;
		case 'federation.unblock':
			return `Unblocked ${s(detail.did) ?? '?'}`;
		case 'federation.block-host':
			return `Blocked everyone whose account is on ${s(detail.host) ?? '?'}`;
		case 'federation.unblock-host':
			return `Unblocked account server ${s(detail.host) ?? '?'}`;
		case 'account.suspend':
			return withReason(`Suspended, ending ${n(detail.sessionsEnded)} session(s)`);
		case 'account.restore':
			return withReason('Restored');
		case 'sessions.revoke':
			return withReason(`Signed out everywhere (${n(detail.sessionsEnded)} session(s))`);
		case 'invite.create': {
			const uses = typeof detail.useCount === 'number' && detail.useCount > 1 ? ` for ${n(detail.useCount)} accounts` : '';
			const note = s(detail.note);
			return `Made invite code ${s(detail.code) ?? '?'}${uses}${note ? ` (${note})` : ''}`;
		}
		case 'invite.disable':
			return withReason(`Disabled invite code ${s(detail.code) ?? '?'}`);
		case 'signup.approve':
		case 'signup.decline':
			return `${action === 'signup.approve' ? 'Approved' : 'Declined'} a request for an account from ${countryName(s(detail.country))}${s(detail.community) ? `, for community ${s(detail.community)}` : ''}`;
		case 'community.suspend':
			return withReason(`Suspended community ${s(detail.slug) ?? '?'}`);
		case 'community.restore':
			return withReason(`Restored community ${s(detail.slug) ?? '?'}`);
		case 'community.limits':
			return withReason(`Set limits of community ${s(detail.slug) ?? '?'} by hand`);
		case 'community.provision':
			return `Tried making community ${s(detail.slug) ?? '?'} again: ${s(detail.result) ?? '?'}`;
		case 'community.allowance':
			return withReason(`Let ${s(detail.did) ?? '?'} make ${n(detail.to)} more communities than everyone may (was ${n(detail.from)})`);
		default:
			return withReason(action);
	}
}
