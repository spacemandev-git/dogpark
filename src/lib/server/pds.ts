/**
 * Our PDS's admin client, built once from the environment, for /admin/invites. It works whenever
 * `PDS_ADMIN_PASSWORD` is set: an install whose PDS is closed to open sign-up hands out invite
 * codes from there. `admin/actions.ts` takes it as an argument so tests can hand in a fake.
 */

import { PDS_ADMIN_PASSWORD, PDS_URL } from '$app/env/private';
import { createPdsAdmin, type PdsAdmin } from './atproto/pds-admin.ts';

export const invitesConfigured = PDS_ADMIN_PASSWORD !== '';

export const pdsAdmin: PdsAdmin = createPdsAdmin({ pdsUrl: PDS_URL, adminPassword: PDS_ADMIN_PASSWORD });
