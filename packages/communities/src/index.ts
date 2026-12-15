/** Communities, their hosts, plans and limits. See `types.ts` for the contract and docs/communities.md. */

export type * from './types.ts';
export * from './plans.ts';
export { RESERVED_SLUGS, slugProblem, normalizeHost, checkDomain, handleLabelProblem } from './names.ts';
export {
  createCommunities,
  CommunityError,
  PAST_DUE_GRACE_MS,
  HANDLE_LAPSE_MS,
  type CommunitiesOptions,
  type CommunityService,
  type CreateInput,
  type IconInput,
  type DomainRow,
  type BillingState,
  type ErrorCode
} from './communities.ts';
export { createProvisioner, type Provisioner, type ProvisionResult, type ProvisionStep } from './provisioning.ts';
export { createDomains, CHALLENGE_LABEL, type Domains, type VerifyResult } from './domains.ts';
export {
  createBilling,
  billingConfigFromEnv,
  verifyCoinflowSignature,
  type Billing,
  type BillingConfig,
  type BillingOptions,
  type BillingStatus,
  type WebhookOutcome
} from './billing.ts';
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
