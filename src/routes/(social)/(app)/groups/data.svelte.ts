// Data seam for group search and discovery: GET /api/groups/search over the API's cached group table.
import type { ViewerGroupStatus } from '@dogpark/shared';
import type { GroupRow } from '@dogpark/index';
import { groupRow, summaryRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { addedGroups, communityHome, communitySettings } from '#lib/social/data/community.svelte.ts';
import type { LoadStatus } from '#lib/social/types.ts';

export function groupsData() {
  const mine = live(social.groups.mine);
  const invites = live(social.groups.invites);
  const requests = live(social.groups.myJoinRequests);
  const state = $state({
    results: null as GroupRow[] | null,
    searchStatus: 'ready' as LoadStatus,
    suggested: [] as GroupRow[],
    suggestedStatus: 'loading' as LoadStatus,
    managersOnly: false,
  });
  communitySettings().then(
    (settings) => (state.managersOnly = settings.whoCreatesGroups === 'managers'),
    () => undefined,
  );
  let seq = 0;

  function loadSuggested() {
    state.suggestedStatus = 'loading';
    social.groups.search('', 12).then(
      (groups) => {
        state.suggested = groups.map(summaryRow);
        state.suggestedStatus = 'ready';
      },
      () => (state.suggestedStatus = 'error'),
    );
  }
  loadSuggested();

  return {
    get results() {
      return state.results;
    },
    get searchStatus() {
      return state.searchStatus;
    },
    /** The person's groups of this community; those added from elsewhere are listed apart. */
    get myGroups() {
      return mine.current.data.filter((g) => !addedGroups.has(g.group.did)).map((g) => groupRow(g.group));
    },
    get canCreate() {
      return !state.managersOnly || communityHome.runs;
    },
    get suggested() {
      const joined = new Set(mine.current.data.map((g) => g.group.did));
      return state.suggested.filter((g) => !joined.has(g.did) && !addedGroups.has(g.did));
    },
    get suggestedStatus() {
      return state.suggestedStatus;
    },
    statusOf(did: string): ViewerGroupStatus {
      if (mine.current.data.some((g) => g.group.did === did)) return 'member';
      if (requests.current.data.some((r) => r.groupDid === did)) return 'pending';
      if (invites.current.data.some((i) => i.groupDid === did)) return 'invited';
      return 'none';
    },
    onsearch(query: string) {
      const mySeq = ++seq;
      if (!query) {
        state.results = null;
        return;
      }
      state.searchStatus = 'loading';
      state.results = [];
      social.groups.search(query).then(
        (groups) => {
          if (mySeq !== seq) return;
          state.results = groups.map(summaryRow);
          state.searchStatus = 'ready';
        },
        () => {
          if (mySeq === seq) state.searchStatus = 'error';
        },
      );
    },
    onretry: loadSuggested,
  };
}
