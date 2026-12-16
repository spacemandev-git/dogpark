/**
 * The provisioner's way to the group host: the social runtime's home-group host
 * (`@dogpark/api`'s `createHomeGroupHost`, over the gateway and the social index), reached lazily
 * so that building the provisioner never starts the social space and a page can hold it
 * synchronously. With the social space off there is no group host to make a group on, and every
 * call says so; provisioning then stores that error and waits.
 */

import type { ProvisioningHost } from '@dogpark/communities';
import { platformUrl, socialEnabled } from '../config.ts';

async function host(): Promise<ProvisioningHost> {
	if (!socialEnabled) throw new Error('The social space is off here, so no home group can be made.');
	const { socialRuntime } = await import('../social/runtime.ts');
	return (await socialRuntime()).homeGroups;
}

export function gatewayProvisioningHost(): ProvisioningHost {
	return {
		findGroup: async (input) => (await host()).findGroup(input),
		createGroup: async (input) => (await host()).createGroup(input),
		setHandle: async (groupDid, handle) => (await host()).setHandle(groupDid, handle),
		putCommunityRecord: async (groupDid, record) => (await host()).putCommunityRecord(groupDid, record)
	};
}

/** This deployment's DID, `did:web:<platform host>` (as `/.well-known/did.json` serves it). */
export function siteServiceDid(): string {
	return `did:web:${platformUrl.hostname}${platformUrl.port ? `%3A${platformUrl.port}` : ''}`;
}
