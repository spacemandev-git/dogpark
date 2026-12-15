/**
 * A group's member list at any size: the live head of the list (`Groups.group`), then pages fetched
 * over HTTP after it, and search by name or handle, all in the server's one list order. Only the
 * head is live; pages are what the server said when they were fetched.
 */

import { derived, writable, type Readable } from 'svelte/store';
import type { GroupMemberInfo } from '@dogpark/shared';
import type { UserRow } from '@dogpark/index';
import { isApiError } from './api.ts';
import { memberView, type GroupDetail, type MemberView, type RoleView } from './groups.ts';
import type { Loadable } from './live.ts';
import type { Session } from './session.ts';

/** Members per fetched page. */
export const MEMBER_PAGE = 50;

export interface MemberListState {
  /** The search being shown; empty for the whole list. */
  query: string;
  /** In list order. With no search, the live head first. The viewer's own row is here only once the list reaches it; it is always in `me`. */
  members: MemberView[];
  /** The viewer's own membership, wherever it falls, or null. */
  me: MemberView | null;
  /** False once the last page has arrived. */
  more: boolean;
  /** True while a page or a search is on its way. */
  loading: boolean;
  error: string | null;
}

interface Pages {
  query: string;
  /** Rows fetched so far, in list order. */
  rows: GroupMemberInfo[];
  /** Where the next page starts, or null at the end. Undefined before the first page of a search. */
  next: string | null | undefined;
  loading: boolean;
  error: string | null;
}

export class MemberList {
  readonly state: Readable<MemberListState>;
  private readonly pages = writable<Pages>({ query: '', rows: [], next: undefined, loading: false, error: null });
  private current: Pages = { query: '', rows: [], next: undefined, loading: false, error: null };
  private detail: GroupDetail | null = null;
  /** Bumped on every new search, so an answer to an older one is dropped. */
  private generation = 0;

  constructor(
    private readonly session: Session,
    private readonly groupDid: string,
    group: Readable<Loadable<GroupDetail>>,
    myDid: () => string | null,
  ) {
    this.pages.subscribe((p) => (this.current = p));
    this.state = derived([group, this.pages], ([g, p]) => {
      this.detail = g.data;
      const me = myDid();
      const byId = new Map(g.data.roles.map((r) => [r.roleId, r]));
      const fetched = p.rows.map((r) => pageMember(r, byId));
      const mine = g.data.members.find((m) => m.did === me) ?? null;
      if (p.query) {
        return { query: p.query, members: fetched, me: mine, more: p.next !== null, loading: p.loading || p.next === undefined, error: p.error };
      }
      // The live head wins over a fetched copy of the same person; my own row joins the list only
      // where the head or the pages reach it.
      const head = headOf(g.data);
      const seen = new Set(head.map((m) => m.did));
      const members = [...head, ...fetched.filter((m) => !seen.has(m.did))];
      const more = g.data.moreMembersAfter !== null && p.next !== null;
      return { query: '', members, me: mine, more, loading: p.loading || g.status === 'loading', error: p.error ?? g.error };
    });
  }

  /** Shows the members whose name or handle has `q` in it, or the whole list for an empty `q`. */
  search(q: string): Promise<void> {
    const query = q.trim().replace(/^@/, '').slice(0, 100);
    if (query === this.current.query) return Promise.resolve();
    this.generation++;
    this.pages.set({ query, rows: [], next: undefined, loading: false, error: null });
    return query ? this.more() : Promise.resolve();
  }

  /** Fetches the next page. */
  async more(): Promise<void> {
    const p = this.current;
    if (p.loading || p.next === null) return;
    const after = p.next ?? (p.query ? undefined : (this.detail?.moreMembersAfter ?? undefined));
    if (!p.query && !after) return;
    const generation = this.generation;
    this.pages.update((x) => ({ ...x, loading: true, error: null }));
    try {
      const page = await this.fetchAfter(p.query, after, p.rows);
      if (generation !== this.generation) return;
      this.pages.update((x) => {
        // A restart after a 409 can bring back rows already held.
        const held = new Set(x.rows.map((r) => r.user.did));
        return { ...x, rows: [...x.rows, ...page.members.filter((r) => !held.has(r.user.did))], next: page.next, loading: false };
      });
    } catch (error) {
      if (generation !== this.generation) return;
      const message = error instanceof Error ? error.message : 'The members could not be loaded.';
      this.pages.update((x) => ({ ...x, loading: false, error: message }));
    }
  }

  /**
   * Shows a change this client made to a fetched row (pages are not live): new roles, or null for
   * someone removed. Where they now sort is fixed by the next fetch, not here.
   */
  amend(did: string, roles: string[] | null): void {
    this.pages.update((x) => ({
      ...x,
      rows: roles === null ? x.rows.filter((r) => r.user.did !== did) : x.rows.map((r) => (r.user.did === did ? { ...r, roles } : r)),
    }));
  }

  /** Drops what was fetched and starts again from the head, after a change that moves people around. */
  refresh(): Promise<void> {
    const query = this.current.query;
    this.generation++;
    this.pages.set({ query, rows: [], next: undefined, loading: false, error: null });
    return query ? this.more() : Promise.resolve();
  }

  /**
   * One page after `after`. When that member has left (409), the page starts after the one fetched
   * before them instead, and so on back to the head, so leaving never skips anyone.
   */
  private async fetchAfter(q: string, after: string | undefined, fetched: readonly GroupMemberInfo[]): Promise<{ members: GroupMemberInfo[]; next: string | null | undefined }> {
    let anchor = after;
    let back = fetched.length - 1;
    for (;;) {
      const query: { q?: string; after?: string; limit: number } = { limit: MEMBER_PAGE };
      if (q) query.q = q;
      if (anchor) query.after = anchor;
      try {
        return await this.session.api.call('GET /api/groups/:did/members', { params: { did: this.groupDid }, query });
      } catch (error) {
        if (!(isApiError(error) && error.status === 409)) throw error;
        // Step back past the row that left; out of fetched rows, start over from the head's end
        // (or the top, for a search), where the live head takes care of itself.
        while (back >= 0 && fetched[back]!.user.did === anchor) back--;
        if (back >= 0) anchor = fetched[back--]!.user.did;
        else if (q && anchor) anchor = undefined;
        // The head's own end left: the live head moves on by itself, and the next call starts after its new end.
        else return { members: [], next: undefined };
      }
    }
  }
}

/** The live head without my own row when that is the extra one past its end; pages reach it in its place. */
function headOf(detail: GroupDetail): MemberView[] {
  if (!detail.moreMembersAfter) return detail.members;
  const end = detail.members.findIndex((m) => m.did === detail.moreMembersAfter);
  return end < 0 ? detail.members : detail.members.slice(0, end + 1);
}

function pageMember(info: GroupMemberInfo, byId: ReadonlyMap<string, RoleView>): MemberView {
  const user: UserRow = {
    did: info.user.did,
    handle: info.user.handle,
    displayName: info.user.displayName,
    avatarUrl: info.user.avatarUrl,
    bio: '',
    e2eePublicKey: '',
    createdAt: 0,
    updatedAt: 0,
  };
  return memberView({ memberDid: info.user.did, roles: JSON.stringify(info.roles), joinedAt: info.joinedAt, confirmed: info.confirmed }, byId, info.user.handle ? user : undefined);
}
