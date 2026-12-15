/**
 * Invite codes kept in memory, standing in for the PDS's admin API under DEV_AUTH and in the
 * tests. `redeem` plays someone signing up with a code, which the real PDS does on its own page.
 */

import { randomBytes } from 'node:crypto';
import type { PdsAdmin, PdsInviteCode } from '../pds-admin.ts';

export interface MemoryPdsAdmin extends PdsAdmin {
  /** Uses a code for `did`, as the PDS's sign-up would. Throws if the code cannot be used. */
  redeem(code: string, did: string): void;
  /** Adds a code as if it were made outside Dog Park (the deploy script, `goat`). */
  seed(code: PdsInviteCode): void;
}

export function createMemoryPdsAdmin(now: () => number): MemoryPdsAdmin {
  const codes: PdsInviteCode[] = [];
  const copy = (c: PdsInviteCode): PdsInviteCode => ({ ...c, uses: c.uses.map((u) => ({ ...u })) });
  const newest = () => [...codes].sort((a, b) => b.createdAt - a.createdAt || b.code.localeCompare(a.code));
  const part = () => randomBytes(4).toString('hex').slice(0, 5);
  return {
    async listInviteCodes({ limit, cursor }) {
      const all = newest();
      const start = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
      const page = all.slice(start, start + limit);
      return { codes: page.map(copy), cursor: start + limit < all.length ? String(start + limit) : null };
    },
    async createInviteCode(useCount) {
      const code = `dogpark-test-${part()}-${part()}`;
      codes.push({ code, available: useCount, disabled: false, forAccount: 'admin', createdBy: 'admin', createdAt: now(), uses: [] });
      return code;
    },
    async disableInviteCode(code) {
      const found = codes.find((c) => c.code === code);
      if (found) found.disabled = true;
    },
    redeem(code, did) {
      const found = codes.find((c) => c.code === code);
      if (!found || found.disabled || found.uses.length >= found.available) throw new Error('InvalidInviteCode');
      found.uses.unshift({ usedBy: did, usedAt: now() });
    },
    seed(code) {
      codes.push(copy(code));
    },
  };
}
