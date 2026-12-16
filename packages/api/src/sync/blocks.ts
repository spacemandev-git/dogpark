/**
 * Who the reconciler leaves out: a person a site admin blocked, a local account a site admin
 * suspended, and anyone whose account server is a blocked host or a name under one (the home's
 * block lists, `federation/home/store.ts`). A block at sign-in alone would not keep them out, since
 * they can join an open group at the group host and write to their own server directly.
 */

import type { ResolveDid } from '../federation/home/service-auth.ts';
import { accountServerHost } from '../federation/home/service-auth.ts';
import { hostUnder } from '../federation/home/sessions.ts';
import type { FederationHomeStore } from '../federation/home/store.ts';

/** Of `dids`, those whose content is not to be shown. */
export type ShutOut = (dids: Iterable<string>) => Promise<Set<string>>;

/** Asked at once, so a board with many authors costs a few round trips, not one per author. */
const AT_ONCE = 16;

export function blockedAuthors(store: Pick<FederationHomeStore, 'person' | 'localAccount' | 'blockedHosts'>, resolveDid: ResolveDid): ShutOut {
  return async (dids) => {
    const out = new Set<string>();
    const hosts = (await store.blockedHosts()).map((b) => b.host);
    const check = async (did: string) => {
      const [person, account] = await Promise.all([store.person(did), store.localAccount(did)]);
      if (person?.blockedAt || account?.suspended) return out.add(did);
      if (hosts.length === 0) return;
      const named = [person?.pdsHost ?? ''];
      // The account server their DID names now. A document that cannot be read blocks nobody: their
      // repo could not be read either, so nothing of theirs changes this pass.
      const document = await resolveDid(did, { fresh: false }).catch(() => null);
      if (document && typeof document === 'object') named.push(accountServerHost(document as Record<string, unknown>) ?? '');
      if (named.some((host) => host && hosts.some((blocked) => hostUnder(host, blocked)))) out.add(did);
    };
    const queue = [...new Set(dids)];
    while (queue.length) await Promise.all(queue.splice(0, AT_ONCE).map(check));
    return out;
  };
}
