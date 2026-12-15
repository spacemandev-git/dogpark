/**
 * The platform's moving parts around the communities service: provisioning (over the group host),
 * and custom domains (over DNS and Fly's certificate API), each built once from this deployment's
 * settings, plus the background work that keeps them current (`work.ts`).
 *
 * Every getter is synchronous: `hooks.server.ts` waits for `communitiesReady()` before any page or
 * endpoint runs, and everything here is built from that service on first use. Pages call these;
 * nothing else builds a provisioner or domains.
 */

import {
	CommunityError,
	createDomains,
	createProvisioner,
	nodeDns,
	type CertificateCounts,
	type DomainTarget,
	type Domains,
	type Provisioner
} from '@dogpark/communities';
import { communities } from '../site.ts';
import { certificatesConfig, platformHost } from '../config.ts';
import { flyCertificates, unavailableCertificates, flyDomainTarget } from './certificates.ts';
import { gatewayProvisioningHost, siteServiceDid } from './provisioning-host.ts';

interface Built {
	provisioner?: Provisioner;
	domains?: Domains;
	target?: DomainTarget & { load(): Promise<void> };
}

// Built once per communities service: a dev server's reload of `site.ts` makes a new service, and
// parts built on the old one would read and write through a stale copy.
const parts = new WeakMap<object, Built>();
function builtFor(): Built {
	const service = communities();
	let b = parts.get(service);
	if (!b) parts.set(service, (b = {}));
	return b;
}

/**
 * Makes a community's home group, gives it the community's host as its handle, and publishes the
 * community record. Call `advance(id)` after `communities().create(...)` and on "try again";
 * `publishRecord(id)` after a community's details, icon or groups change (`afterCommunityChange`
 * does both checks for you).
 */
export function provisioner(): Provisioner {
	const built = builtFor();
	built.provisioner ??= createProvisioner(communities(), {
		host: gatewayProvisioningHost(),
		serviceDid: siteServiceDid()
	});
	return built.provisioner;
}

/**
 * Whether custom domains can be added here. False without FLY_CERTS_TOKEN (and on any self-hosted
 * install): pages must not offer to add a domain, and `domains().add` would be refused anyway.
 */
export function domainsEnabled(): boolean {
	return certificatesConfig !== null;
}

/**
 * Custom domains. With `domainsEnabled()` false, `add` refuses every domain (the certificate
 * provider says so) and the rest only reports what is already stored.
 */
export function domains(): Domains {
	const built = builtFor();
	if (built.domains) return built.domains;
	const made = createDomains(communities(), {
		dns: nodeDns(),
		certificates: certificatesConfig ? flyCertificates(certificatesConfig) : unavailableCertificates(),
		target: domainTarget() ?? { cnames: [], addresses: [] },
		ownDomains: [platformHost]
	});
	built.domains = certificatesConfig
		? made
		: {
				...made,
				add: async () => {
					throw new CommunityError('domains-disabled', 'Custom domains are not available on this server.');
				}
			};
	return built.domains;
}

/** Where custom domains point, learned from Fly (null with custom domains off). For the scheduler. */
export function domainTarget(): (DomainTarget & { load(): Promise<void> }) | null {
	if (!certificatesConfig) return null;
	const built = builtFor();
	built.target ??= flyDomainTarget({ ...certificatesConfig, platformHost });
	return built.target;
}

/**
 * How many certificates the operator pays for, across every community: one per verified domain,
 * and a wildcard (about ten times the price) per domain with member handles on.
 */
export function certificateCounts(): CertificateCounts {
	return domains().counts();
}

/**
 * After a community's name, description, listing, icon or groups changed: republishes its public
 * record (or removes it, for an unlisted one). Never throws: the scheduler's sweep republishes
 * nothing by itself, so a failure is logged and the next change tries again.
 */
export async function afterCommunityChange(communityId: string): Promise<void> {
	try {
		await provisioner().publishRecord(communityId);
	} catch (error) {
		console.error('communities: publishing the record failed', {
			communityId,
			error: error instanceof Error ? error.message : 'error'
		});
	}
}

export { startPlatformWork, stopPlatformWork } from './work.ts';
