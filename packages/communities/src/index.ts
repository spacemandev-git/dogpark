/** Communities, their hosts, domains and limits. See `types.ts` for the contract and docs/communities.md. */

export type * from './types.ts';
export * from './limits.ts';
export { RESERVED_SLUGS, slugProblem, normalizeHost, checkDomain, handleLabelProblem } from './names.ts';
export {
  createCommunities,
  CommunityError,
  type CommunitiesOptions,
  type CommunityService,
  type CreateInput,
  type IconInput,
  type DomainRow,
  type ErrorCode
} from './communities.ts';
export { createProvisioner, type Provisioner, type ProvisionResult, type ProvisionStep } from './provisioning.ts';
export { createDomains, CHALLENGE_LABEL, type Domains, type VerifyResult, type CertificateCounts } from './domains.ts';
export {
  nodeDns,
  DnsUnavailable,
  certificateMessage,
  type DnsResolver,
  type DomainTarget,
  type Certificates,
  type CertificateInfo,
  type CertificateState,
  type DnsRecord,
  type ProvisioningHost
} from './ports.ts';
export { communityRecord, groupMembershipRecord, groupAgrees, COMMUNITY_NSID, type CommunityRecord } from './record.ts';
