/**
 * Makes the self-hosted install's service account, app.pack.<DOMAIN>, on its own PDS: the account
 * the web app reads every group with (docs/self-hosting.md, "First start"). Runs inside the web
 * container, which already holds both passwords, against the PDS on the compose network:
 *
 *   docker compose run --rm --no-deps -v "$PWD/../..:/repo:ro" -w /repo --entrypoint bun web infra/selfhost/accounts.ts
 *
 * Safe to run again. The same code makes Dog Park's own accounts (scripts/deploy.ts, accounts).
 */

import { ensureAccount } from '../../scripts/lib/pds-accounts.ts';

const handle = process.env.SERVICE_ACCOUNT_HANDLE ?? '';
const domain = (process.env.PDS_HANDLE_DOMAIN ?? '').replace(/^\./, '');
const admin = process.env.PDS_ADMIN_PASSWORD ?? '';
const password = process.env.SERVICE_ACCOUNT_PASSWORD ?? '';
if (!handle || !domain || !admin || !password) {
	console.error('✗ Run this in the web container: it needs SERVICE_ACCOUNT_HANDLE, PDS_HANDLE_DOMAIN, PDS_ADMIN_PASSWORD and SERVICE_ACCOUNT_PASSWORD.');
	process.exit(1);
}

const did = await ensureAccount('http://pds:3000', admin, {
	handle,
	// `app` is reserved by the PDS for anyone but its admin: made under another name, then renamed.
	createAs: `dogpark-svc.${domain}`,
	email: `app@${domain}`,
	password,
	knownDid: process.env.SERVICE_ACCOUNT_DID || undefined
});
console.log(`${handle} = ${did}`);
