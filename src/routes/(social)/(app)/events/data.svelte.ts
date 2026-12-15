// Data for the cross-group events list and the new-event form.
import { goto } from '$app/navigation';
import { hasPower } from '@dogpark/shared';
import { eventRow, groupRow, summaryRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { eventPath } from '#lib/social/paths.ts';
import type { GroupRow } from '@dogpark/index';
import { groupDetail } from '#lib/social/data/groups.svelte.ts';
import { eventEditor, eventInput } from '../g/[handle]/events/data.svelte.ts';

const mine = live(social.groups.mine);

/** Groups where the viewer holds `manageEvents` (each group's detail says what the viewer may do). */
function eventGroups(): GroupRow[] {
  return mine.current.data.filter((g) => hasPower(groupDetail(g.group.did).data.viewer.powers, 'manageEvents')).map((g) => groupRow(g.group));
}

export function eventsData() {
  const list = live(social.events.list());
  const rsvps = live(social.events.myRsvps);
  return {
    get events() {
      const { upcoming, past } = list.current.data;
      return [...upcoming, ...past].map((e) => ({
        event: eventRow(e),
        // An event I joined as a guest is in a group I'm not in; its row carries only the DID.
        group: e.group ? groupRow(e.group) : summaryRow({ did: e.groupDid, handle: e.groupDid, name: 'Another group', description: '', avatarUrl: '', bannerUrl: '', visibility: 'public', joinPolicy: 'open', listed: false, memberCount: 0, community: null }),
        rsvp: rsvps.current.data.get(e.uri) ?? null,
      }));
    },
    get status() {
      return list.current.status;
    },
    get canCreate() {
      return eventGroups().length > 0;
    },
    get now() {
      return clock.now;
    },
    onretry: retry,
  };
}

export function newEventData() {
  const editor = eventEditor(async (draft) => {
    const uri = await social.events.create(draft.groupDid, await eventInput(draft));
    const group = mine.current.data.find((g) => g.group.did === draft.groupDid)?.group;
    await goto(eventPath(group?.handle ?? draft.groupDid, uri));
  });
  return {
    get groups() {
      return eventGroups();
    },
    /** Until each group's detail says what the viewer may do, the list of groups is not known. */
    get groupsLoading() {
      return mine.current.status === 'loading' || mine.current.data.some((g) => groupDetail(g.group.did).status === 'loading');
    },
    get saving() {
      return editor.saving;
    },
    get error() {
      return editor.error;
    },
    onsave: editor.onsave,
  };
}
