/** The terms of service: the platform's page, sent to from a community's host, absent on a self-hosted server. */

import { operatorPage } from '#lib/server/operator.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => ({ operator: operatorPage(event) });
