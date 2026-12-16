/**
 * DID documents of members of other deployments, for checking their sign-in tokens: the same
 * resolver and guarded fetch the live gateway reads documents with (`atproto/live/index.ts`), so a
 * DID can name only public servers, with no redirects, and an answer bounded in time and size
 * (`guardedFetch`'s defaults, ample for a DID document).
 */

import { createDidResolver } from '@atproto/oauth-client';
import type { Config } from '../../config.ts';
import { guardedFetch } from '../../embed/ssrf.ts';
import { localNetworkGuard } from '../local-network.ts';
import type { ResolveDid } from './service-auth.ts';

export function createDidDocuments(config: Config, outward?: typeof fetch): ResolveDid {
  const plc = config.atproto.plcUrl;
  const allowHttp = config.env !== 'production' && plc.startsWith('http:');
  // The PLC directory is ours to configure; every other server is one a DID named.
  const resolver = createDidResolver({ plcDirectoryUrl: plc, allowHttp, fetch: outward ?? guardedFetch(new Set([new URL(plc).host]), localNetworkGuard(config.env !== 'production')) });
  return (did, { fresh }) => resolver.resolve(did as Parameters<typeof resolver.resolve>[0], fresh ? { noCache: true } : undefined);
}
