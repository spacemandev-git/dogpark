/**
 * Sample data for the gallery and for the routes until they are connected to live stores. Everything
 * is shaped exactly like the index rows and API responses the live app receives, so screens see
 * no difference. Times are relative to when the module loads, so "2 days from now" stays true.
 */

import {
  BUILTIN_ROLES,
  NSID,
  POLL_DURATION_MS,
  SELF,
  buildFacets,
  compositeId,
  recordUri,
  spaceUri,
  type ChatPayload,
  type Embed,
  type JoinRequestInfo,
  type LastLocation,
  type MediaRef,
  type ModSubject,
  type Power,
  type UserSummary,
} from '@dogpark/shared';
import type {
  ChannelMessageRow,
  ChannelRow,
  ChatMemberRow,
  ChatRow,
  CommentRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  MembershipRow,
  NotificationRow,
  PostRow,
  RoleRow,
  RsvpRow,
  TicketRow,
  UserRow,
} from '@dogpark/index';
import type { MediaResolver } from '../media.ts';
import type { CommunitySiteView } from '../site.ts';
import type { ChatMessageView, ChatPreview, MapConfig, PostItem } from '../types.ts';
import { fx } from './media/index.ts';

export const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const ago = (ms: number) => NOW - ms;
export const ahead = (ms: number) => NOW + ms;

/** Sample images bundled with the gallery. Media IDs `fx-<name>` resolve to them. */
export const fixtureMediaResolver: MediaResolver = {
  full: (id) => (id.startsWith('fx-') ? fx(id.slice(3)) : `/media/${encodeURIComponent(id)}`),
  thumb: (id) => (id.startsWith('fx-') ? fx(id.slice(3)) : `/media/${encodeURIComponent(id)}/thumb`),
  // No API to proxy through: every link preview shows the same bundled picture.
  embedImage: () => fx('park'),
};

// ----- People -----------------------------------------------------------------------------------

function user(slug: string, handle: string, displayName: string, bio = '', opts: Partial<UserRow> = {}): UserRow {
  return {
    did: `did:plc:${slug}`,
    handle,
    displayName,
    avatarUrl: '',
    bio,
    e2eePublicKey: `pk-${slug}`,
    createdAt: ago(200 * DAY),
    updatedAt: ago(3 * DAY),
    ...opts,
  };
}

/** The community the gallery's screens are shown in. */
export const SITE: CommunitySiteView = {
  kind: 'community',
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'bonfire',
  name: 'Bonfire',
  description: 'Neighbors who meet around the fire pit on Fridays.',
  accent: '#E8875B',
  iconVersion: 0,
  iconTag: '0',
  homeGroupDid: 'did:plc:bonfirehome',
  platformOrigin: 'http://localhost:5173',
  elsewhere: null,
};

export const ME = user('m4ya0kafor7x2b3c4d5e6f', 'maya.dogpark.space', 'Maya Okafor', 'Dog person, gardener, occasional runner. Laurelhurst since 2019.');
export const PRIYA = user('pr1yashah9k8j7h6g5f4e', 'priyashah.dogpark.space', 'Priya Shah', 'Walk leader. Two beagles, zero chill.', { avatarUrl: fx('avatar-priya') });
export const JONAH = user('j0nahreyes3m4n5b6v7c8', 'jonah-reyes.bsky.social', 'Jonah Reyes', 'Moderator. Ask me about leash training.', { avatarUrl: fx('avatar-jonah') });
export const THEO = user('the0lindqvist2q3w4e5r6', 'theo.lindqvist.dev', 'Theo Lindqvist', 'Runs before coffee.');
export const AMARA = user('amara0nwosu1z2x3c4v5b', 'amara.dogpark.space', 'Amara Nwosu', 'Garden coordinator.');
export const SAM = user('samwh1taker6y7u8i9o0p', 'samw.bsky.social', 'Sam Whitaker');
export const LENA = user('lenapark4a5s6d7f8g9h0', 'lena.dogpark.space', 'Lena Park', 'Run club pacer, 5K and up.');
export const DIEGO = user('d1egoalvarez5t6y7u8i9', 'diego.dogpark.space', 'Diego Alvarez');
export const HANA = user('hanasat0q1w2e3r4t5y6u', 'hana.sato.social', 'Hana Sato', 'Seed library volunteer.');
export const FELIX = user('fel1xbrandt8i9o0p1a2s', 'felix.dogpark.space', 'Felix Brandt', '', { e2eePublicKey: '' });
export const ROSA = user('ros4mendes3d4f5g6h7j8', 'rosa.dogpark.space', 'Rosa Mendes', 'Tenant organizer.');
export const BEN = user('benfr0st9k8l7m6n5b4v3', 'deals4u.example.com', 'Ben Frost');

export const USERS: UserRow[] = [ME, PRIYA, JONAH, THEO, AMARA, SAM, LENA, DIEGO, HANA, FELIX, ROSA, BEN];
export const PEOPLE: ReadonlyMap<string, UserRow> = new Map(USERS.map((u) => [u.did, u]));
/** Near Laurelhurst Park, Portland: inside the garden's area, outside the tenants'. */
export const MY_LOCATION: LastLocation = { latitude: 45.523, longitude: -122.627, at: NOW - 40 * 60_000 };

/** What the API hands out for maps. Tiles do not load in the gallery without it running. */
export const MAP: MapConfig = { tileUrl: '/map/tiles/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 18 };

const areaJson = (latitude: number, longitude: number, radiusMeters: number, unit: 'mi' | 'km') => JSON.stringify({ center: { latitude, longitude }, radiusMeters, unit });

export const summary = (u: UserRow): UserSummary => ({ did: u.did, handle: u.handle, displayName: u.displayName, avatarUrl: u.avatarUrl });
export const MENTIONABLE: UserSummary[] = USERS.filter((u) => u.did !== ME.did).map(summary);

// ----- Groups -----------------------------------------------------------------------------------

function group(slug: string, address: string, name: string, description: string, opts: Partial<GroupRow> = {}): GroupRow {
  return {
    did: `did:plc:${slug}`,
    handle: `${address}.groups.dogpark.space`,
    name,
    description,
    avatarUrl: '',
    bannerUrl: '',
    visibility: 'public',
    joinPolicy: 'approval',
    listed: true,
    memberCount: 40,
    postSeq: 20,
    createdAt: ago(400 * DAY),
    updatedAt: ago(5 * DAY),
    area: '',
    createGroups: '',
    ...opts,
  } as GroupRow;
}

export const DOGS = group(
  'gr0uplaurelhurstd0gs1a',
  'laurelhurst-dogs',
  'Laurelhurst Dog Walkers',
  'Morning and evening pack walks around Laurelhurst Park, lost-and-found, vet tips and the occasional birthday pupcake. All sizes and speeds welcome.',
  { memberCount: 214, bannerUrl: fx('park'), createdAt: ago(900 * DAY) },
);
export const GARDEN = group(
  'gr0upeastsidegarden2b',
  'eastside-garden',
  'Eastside Community Garden',
  'Plot holders and volunteers at the SE Ash Street garden. Watering rota, workdays, seed swaps and harvest sharing.',
  { visibility: 'private', memberCount: 58, bannerUrl: fx('garden'), area: areaJson(45.5205, -122.6402, 3219, 'mi') },
);
export const RUNNERS = group(
  'gr0upsaturdayrunclub3c',
  'saturday-runners',
  'Saturday Morning Run Club',
  '5K and 10K group runs every Saturday at 8, from the Eastbank Esplanade. No-drop: we wait for everyone.',
  { joinPolicy: 'open', memberCount: 131, bannerUrl: fx('run') },
);
export const TENANTS = group(
  'gr0upriversidetenant4d',
  'riverside-tenants',
  'Riverside Tenants Association',
  'For tenants of the Riverside Apartments on SE Water Ave. Repairs, building meetings and know-your-rights resources.',
  { visibility: 'private', joinPolicy: 'invite', memberCount: 37, area: areaJson(45.5068, -122.6661, 805, 'mi'), bannerUrl: fx('river') },
);
export const BOARDGAMES = group('gr0upboardgamenight5e', 'pdx-board-games', 'Portland Board Game Night', 'Weekly game nights at rotating cafés. Bring a game or learn a new one.', { joinPolicy: 'open', memberCount: 412 });
export const SOURDOUGH = group('gr0upsourdoughswap6f7', 'sourdough-swap', 'Sourdough Swap', 'Share starter, trade loaves, troubleshoot flat bakes.', { memberCount: 89 });
export const TOOLS = group('gr0upselltoollibrary7g', 'sellwood-tools', 'Sellwood Tool Library', 'Borrow ladders, drills and garden tools from your neighbors.', { memberCount: 156 });
export const BIRDS = group('gr0upwillamettebirds8h', 'willamette-birds', 'Willamette Bird Watchers', 'Sightings, walks and photo sharing along the Willamette.', { joinPolicy: 'open', memberCount: 302, bannerUrl: fx('river') });

export const MY_GROUPS: GroupRow[] = [DOGS, GARDEN, RUNNERS, TENANTS];
export const OTHER_GROUPS: GroupRow[] = [BOARDGAMES, SOURDOUGH, TOOLS, BIRDS];
export const ALL_GROUPS: GroupRow[] = [...MY_GROUPS, ...OTHER_GROUPS];
export const GROUP_STATUS: Record<string, 'member' | 'pending' | 'invited' | 'none'> = {
  [DOGS.did]: 'member',
  [GARDEN.did]: 'member',
  [RUNNERS.did]: 'member',
  [TENANTS.did]: 'member',
  [SOURDOUGH.did]: 'pending',
  [TOOLS.did]: 'invited',
};

// ----- Roles and memberships --------------------------------------------------------------------

const ALL_POWERS: Power[] = ['manageGroup', 'manageMembers', 'moderate', 'manageChannels', 'manageEvents'];

function role(g: GroupRow, roleId: string, name: string, color: string, emoji: string, powers: Power[], position: number, opts: Partial<RoleRow> = {}): RoleRow {
  return {
    id: compositeId(g.did, roleId),
    groupDid: g.did,
    roleId,
    name,
    description: '',
    color,
    emoji,
    powers: JSON.stringify(powers),
    permissions: '[]',
    canAssign: roleId === BUILTIN_ROLES.admin ? '["*"]' : '[]',
    isDefault: roleId === BUILTIN_ROLES.member,
    isBot: roleId === BUILTIN_ROLES.app,
    position,
    ...opts,
  };
}

function standardRoles(g: GroupRow): RoleRow[] {
  return [
    role(g, BUILTIN_ROLES.admin, 'Admin', 'lavender', '🛡️', ALL_POWERS, 0, { description: 'Runs the group.' }),
    role(g, BUILTIN_ROLES.member, 'Member', 'slate', '', [], 99),
    role(g, BUILTIN_ROLES.app, 'App', '', '', [], 100),
  ];
}

export const ROLES: Record<string, RoleRow[]> = {
  [DOGS.did]: [
    ...standardRoles(DOGS),
    role(DOGS, 'moderator', 'Moderator', 'sky', '🧹', ['moderate', 'manageMembers'], 1, { canAssign: '["walk-leader"]', description: 'Keeps things friendly and lets new people in.' }),
    role(DOGS, 'walk-leader', 'Walk leader', 'green', '🐕', ['manageEvents'], 2, { description: 'Leads the pack walks.' }),
  ],
  [GARDEN.did]: [...standardRoles(GARDEN), role(GARDEN, 'volunteer', 'Volunteer', 'butter', '🌱', ['manageEvents'], 2)],
  [RUNNERS.did]: [...standardRoles(RUNNERS), role(RUNNERS, 'pacer', 'Pacer', 'peach', '⏱️', [], 2)],
  [TENANTS.did]: [...standardRoles(TENANTS), role(TENANTS, 'steward', 'Building steward', 'rose', '', ['moderate'], 1)],
};
for (const g of OTHER_GROUPS) ROLES[g.did] = standardRoles(g);

function membership(g: GroupRow, u: UserRow, roles: string[], joinedDaysAgo: number): MembershipRow {
  return { id: compositeId(g.did, u.did), groupDid: g.did, memberDid: u.did, roles: JSON.stringify(roles), joinedAt: ago(joinedDaysAgo * DAY), confirmed: true };
}

export const MEMBERSHIPS: MembershipRow[] = [
  membership(DOGS, ME, ['admin', 'member'], 800),
  membership(DOGS, JONAH, ['moderator', 'member'], 600),
  membership(DOGS, PRIYA, ['walk-leader', 'member'], 500),
  membership(DOGS, THEO, ['member'], 120),
  membership(DOGS, AMARA, ['member'], 90),
  membership(DOGS, SAM, ['member'], 30),
  membership(DOGS, LENA, ['member'], 12),
  membership(DOGS, DIEGO, ['member'], 4),
  membership(DOGS, BEN, ['member'], 1),
  membership(GARDEN, AMARA, ['admin', 'member'], 300),
  membership(GARDEN, ME, ['volunteer', 'member'], 200),
  membership(GARDEN, SAM, ['member'], 100),
  membership(GARDEN, HANA, ['volunteer', 'member'], 80),
  membership(RUNNERS, THEO, ['admin', 'member'], 350),
  membership(RUNNERS, LENA, ['pacer', 'member'], 200),
  membership(RUNNERS, ME, ['member'], 60),
  membership(RUNNERS, DIEGO, ['member'], 40),
  membership(TENANTS, ROSA, ['admin', 'member'], 500),
  membership(TENANTS, ME, ['member'], 20),
];

export function membersOf(groupDid: string): MembershipRow[] {
  return MEMBERSHIPS.filter((m) => m.groupDid === groupDid);
}

// ----- Posts and comments -----------------------------------------------------------------------

function postUri(g: GroupRow, author: UserRow, rkey: string): string {
  return recordUri({ authority: g.did, type: NSID.boardSpace, skey: SELF, repo: author.did, collection: NSID.post, rkey });
}

function img(name: string, alt: string, width = 800, height = 600): MediaRef {
  return { id: `fx-${name}`, kind: 'image', mime: 'image/svg+xml', size: 48_000, width, height, alt };
}

let seq = 0;
function post(
  g: GroupRow,
  author: UserRow,
  rkey: string,
  text: string,
  createdAt: number,
  opts: Partial<PostItem> & { mentions?: UserRow[]; mediaRefs?: MediaRef[]; embedValue?: Embed; pollValue?: { options: string[]; tally: number[] } } = {},
): PostItem {
  const { mentions = [], mediaRefs = [], embedValue, pollValue, ...rest } = opts;
  return {
    uri: postUri(g, author, rkey),
    groupDid: g.did,
    seq: ++seq,
    authorDid: author.did,
    text,
    facets: JSON.stringify(buildFacets(text, mentions.map((m) => ({ handle: m.handle, did: m.did })))),
    media: JSON.stringify(mediaRefs),
    embed: embedValue ? JSON.stringify(embedValue) : '',
    createdAt,
    editedAt: 0,
    commentCount: 0,
    hidden: false,
    poll: pollValue ? JSON.stringify({ options: pollValue.options, endsAt: createdAt + POLL_DURATION_MS }) : '',
    pollTally: pollValue ? JSON.stringify(pollValue.tally) : '',
    ...rest,
  };
}

export const EMBED_VIDEO: Embed = {
  url: 'https://www.youtube.com/watch?v=p7Lq2wXk9aM',
  kind: 'video',
  title: 'Loose-leash walking in five minutes a day',
  description: 'A short, practical routine for dogs who pull, from a certified trainer.',
  siteName: 'YouTube',
  image: 'https://i.ytimg.com/vi/p7Lq2wXk9aM/hqdefault.jpg',
  player: { url: 'https://www.youtube-nocookie.com/embed/p7Lq2wXk9aM', width: 16, height: 9 },
};

export const EMBED_LINK: Embed = {
  url: 'https://www.portland.gov/parks/eastbank-esplanade',
  kind: 'link',
  title: 'Vera Katz Eastbank Esplanade',
  description: 'A 1.5-mile path along the east bank of the Willamette River, with a floating walkway and great views of downtown.',
  siteName: 'Portland.gov',
};

export const POSTS: PostItem[] = [
  post(DOGS, PRIYA, '3lcpost0000a', `Saturday pack walk is on! Meet at the east entrance at 9. We'll do the long loop, about 50 minutes. @${JONAH.handle} is bringing the spare leashes. Photos from last week:`, ago(42 * MIN), {
    mentions: [JONAH],
    mediaRefs: [img('park', 'Dogs on the grass by the big oak in Laurelhurst Park'), img('river', 'The river path at sunrise')],
    commentCount: 9,
  }),
  post(RUNNERS, THEO, '3lcpost0000b', 'New route for this weekend: an easy 10K along the Esplanade and back over the Steel Bridge. Flat, scenic, and there are toilets at the halfway point. https://www.portland.gov/parks/eastbank-esplanade', ago(3 * HOUR), {
    embedValue: EMBED_LINK,
    commentCount: 4,
  }),
  post(GARDEN, AMARA, '3lcpost0000c', 'Tomato and pepper seedlings are ready to go to new homes. Take a tray from the shed, and please sign the clipboard so we know which varieties went where.', ago(9 * HOUR), {
    mediaRefs: [img('seedlings', 'Three pots of seedlings on the potting bench')],
    commentCount: 6,
    editedAt: ago(8 * HOUR),
  }),
  post(DOGS, JONAH, '3lcpost0000d', 'For everyone who asked after Tuesday: this is the loose-leash routine I mentioned. Five minutes a day, really works.', ago(26 * HOUR), { embedValue: EMBED_VIDEO, commentCount: 2 }),
  post(RUNNERS, LENA, '3lcpost0000e', "Fall race calendar is attached. I've marked the ones a few of us are signing up for, so you can join a group entry.", ago(2 * DAY), {
    mediaRefs: [{ id: 'fx-race-calendar', kind: 'file', mime: 'application/pdf', size: 312_400, name: 'Fall 2026 race calendar.pdf' }],
    commentCount: 1,
  }),
  post(DOGS, BEN, '3lcpost0000f', 'BEST PRICES on dog supplements!!! DM me for a discount code, limited time only', ago(2 * DAY + 4 * HOUR), { hidden: true }),
  post(DOGS, ME, '3lcpost0000g', `Found: a blue rubber ball with a bell inside, by the off-leash area this morning. It's on the bench by the drinking fountain. @${PRIYA.handle}, I think it might be Biscuit's?`, ago(3 * DAY), {
    mentions: [PRIYA],
    commentCount: 3,
  }),
  post(TENANTS, ROSA, '3lcpost0000h', 'Building meeting moved to Thursday at 7 in the community room. Agenda: the elevator repair timeline and the rent increase notice.', ago(4 * DAY), { commentCount: 12 }),
  post(GARDEN, HANA, '3lcpost0000i', 'The seed library has new arrivals: three kinds of beans, calendula and a lot of kale. Help yourself, and bring back what you save at the end of the season.', ago(5 * DAY), {
    mediaRefs: [img('garden', 'Rows in the community garden'), img('seedlings', 'Seed packets'), img('park', 'The garden gate'), img('run', 'Path to the garden'), img('river', 'Compost bins')],
  }),
  // Polls come last so the indexes above, which other fixtures use, stay put.
  post(DOGS, PRIYA, '3lcpost0000j', 'What time works best for the weekday evening walk?', ago(5 * HOUR + 20 * MIN), {
    pollValue: { options: ['5:30 pm', '6:30 pm', '7:30 pm, after dinner'], tally: [4, 9, 3] },
    commentCount: 2,
  }),
  post(RUNNERS, THEO, '3lcpost0000k', 'Which route should we run for the December group 10K?', ago(2 * DAY + 6 * HOUR), {
    pollValue: { options: ['Esplanade and Steel Bridge', 'Forest Park, Leif Erikson Drive', 'Springwater Corridor'], tally: [11, 14, 6] },
    myVote: 1,
    commentCount: 5,
  }),
];
export const POSTS_BY_URI = new Map(POSTS.map((p) => [p.uri, p]));

function comment(p: PostRow, author: UserRow, rkey: string, text: string, createdAt: number, parent?: CommentRow, opts: Partial<CommentRow> = {}): CommentRow {
  const ref = { authority: p.groupDid, type: NSID.boardSpace, skey: SELF, repo: author.did, collection: NSID.comment, rkey };
  return {
    uri: recordUri(ref),
    postUri: p.uri,
    parentUri: parent?.uri ?? '',
    groupDid: p.groupDid,
    authorDid: author.did,
    text,
    facets: JSON.stringify(buildFacets(text)),
    media: '[]',
    embed: '',
    depth: parent ? parent.depth + 1 : 0,
    createdAt,
    editedAt: 0,
    hidden: false,
    ...opts,
  };
}

const P1 = POSTS[0]!;
const c1 = comment(P1, JONAH, '3lccom00001', 'Leashes are packed! I have two long lines too if anyone is working on recall.', ago(38 * MIN));
const c2 = comment(P1, THEO, '3lccom00002', 'Is the long loop OK for an older dog? Mabel is 12 and slows down after half an hour.', ago(35 * MIN));
const c3 = comment(P1, PRIYA, '3lccom00003', "Totally. There's a shortcut back past the tennis courts at the 25 minute mark, a few of us usually take it.", ago(33 * MIN), c2);
const c4 = comment(P1, THEO, '3lccom00004', 'Perfect, thank you!', ago(31 * MIN), c3);
const c5 = comment(P1, AMARA, '3lccom00005', "I'll take the shortcut with you, Rosie is 11.", ago(29 * MIN), c4);
const c6 = comment(P1, THEO, '3lccom00006', 'Senior dog squad 🐾', ago(27 * MIN), c5);
const c7 = comment(P1, PRIYA, '3lccom00007', 'Love it. I will bring the treat pouch for the seniors.', ago(25 * MIN), c6);
const c8 = comment(P1, AMARA, '3lccom00008', 'Rosie will follow you anywhere now.', ago(22 * MIN), c7);
const c9 = comment(P1, SAM, '3lccom00009', 'First time coming, anything I should know? My dog is a bit nervous around big groups.', ago(15 * MIN));
const c10 = comment(P1, JONAH, '3lccom00010', 'Walk at the back with me, we keep a bit of distance from the pack. More info: https://example.org/shy-dogs', ago(12 * MIN), c9);
export const COMMENTS: CommentRow[] = [c1, c2, c3, c4, c5, c6, c7, c8, c9, c10];

// ----- Channels ---------------------------------------------------------------------------------

function channel(g: GroupRow, skey: string, name: string, description: string, opts: Partial<ChannelRow> = {}): ChannelRow {
  return {
    id: spaceUri({ authority: g.did, type: NSID.channelSpace, skey }),
    groupDid: g.did,
    name,
    description,
    readRoles: '[]',
    messageSeq: 40,
    lastMessageAt: ago(20 * MIN),
    createdAt: ago(300 * DAY),
    ...opts,
  };
}

export const CH_GENERAL = channel(DOGS, '3lcchan0000a', 'general', 'Everything dog, all day.', { lastMessageAt: ago(4 * MIN) });
export const CH_LOST = channel(DOGS, '3lcchan0000b', 'lost-and-found', 'Lost a dog, found a toy? Post here.', { lastMessageAt: ago(2 * DAY) });
export const CH_LEADERS = channel(DOGS, '3lcchan0000c', 'walk-leaders', 'Planning for walk leaders.', { readRoles: '["walk-leader","admin","moderator"]', lastMessageAt: ago(5 * HOUR) });
export const CH_GARDEN = channel(GARDEN, '3lcchan0000d', 'watering-rota', 'Who waters when.', { lastMessageAt: ago(1 * HOUR) });
export const CH_RUN = channel(RUNNERS, '3lcchan0000e', 'general', 'Chat, routes, and who is coming Saturday.', { lastMessageAt: ago(30 * MIN) });
export const CHANNELS: ChannelRow[] = [CH_GENERAL, CH_LOST, CH_LEADERS, CH_GARDEN, CH_RUN];
export const CHANNEL_UNREAD: Record<string, number> = { [CH_GENERAL.id]: 5, [CH_LEADERS.id]: 0, [CH_LOST.id]: 0, [CH_GARDEN.id]: 2, [CH_RUN.id]: 12 };

function message(ch: ChannelRow, author: UserRow, n: number, text: string, createdAt: number, opts: Partial<ChannelMessageRow> & { mentions?: UserRow[]; mediaRefs?: MediaRef[] } = {}): ChannelMessageRow {
  const { mentions = [], mediaRefs = [], ...rest } = opts;
  const skey = ch.id.split('/').pop()!;
  return {
    uri: recordUri({ authority: ch.groupDid, type: NSID.channelSpace, skey, repo: author.did, collection: NSID.message, rkey: `3lcmsg${String(n).padStart(5, '0')}` }),
    channelId: ch.id,
    seq: n,
    groupDid: ch.groupDid,
    authorDid: author.did,
    text,
    facets: JSON.stringify(buildFacets(text, mentions.map((m) => ({ handle: m.handle, did: m.did })))),
    media: JSON.stringify(mediaRefs),
    embed: '',
    replyTo: '',
    createdAt,
    editedAt: 0,
    hidden: false,
    ...rest,
  };
}

const y = ago(DAY + 3 * HOUR);
const m1 = message(CH_GENERAL, PRIYA, 31, 'Anyone else seeing the coyote warnings by the duck pond?', y);
const m2 = message(CH_GENERAL, JONAH, 32, "Yes, parks posted signs. Keep small dogs leashed near the pond after dusk for now.", y + 2 * MIN);
const m3 = message(CH_GENERAL, PRIYA, 33, 'Thanks. Biscuit will be thrilled about the leash.', y + 3 * MIN);
const m4 = message(CH_GENERAL, AMARA, 34, 'Does anyone have a recommendation for a groomer who is good with anxious dogs?', y + 6 * HOUR);
const t = ago(40 * MIN);
const m5 = message(CH_GENERAL, THEO, 35, 'Paws & Claws on Belmont were great with Mabel. They do quiet appointments first thing in the morning.', t, { replyTo: m4.uri });
const m6 = message(CH_GENERAL, ME, 36, `+1 for Paws & Claws. @${AMARA.handle} ask for Jess.`, t + 2 * MIN, { mentions: [AMARA] });
const m7 = message(CH_GENERAL, LENA, 37, 'This morning at the off-leash area:', ago(20 * MIN), { mediaRefs: [img('park', 'Three dogs playing on the grass')] });
const m8 = message(CH_GENERAL, LENA, 38, 'Pure chaos, highly recommend.', ago(19 * MIN));
const m9 = message(CH_GENERAL, BEN, 39, 'Cheap supplements, DM me', ago(10 * MIN), { hidden: true });
const m10 = message(CH_GENERAL, SAM, 40, 'Ha, that is exactly what Saturday mornings look like. See you all at the walk!', ago(4 * MIN));
export const CHANNEL_MESSAGES: ChannelMessageRow[] = [m1, m2, m3, m4, m5, m6, m7, m8, m9, m10];
export const CHANNEL_LAST_READ = 36;

// ----- Events -----------------------------------------------------------------------------------

function eventRow(g: GroupRow, rkey: string, name: string, startsAt: number, durationMs: number, opts: Partial<EventRow> = {}): EventRow {
  return {
    uri: recordUri({ authority: g.did, type: NSID.eventsSpace, skey: SELF, repo: g.did, collection: NSID.event, rkey }),
    groupDid: g.did,
    name,
    description: '',
    bannerUrl: '',
    startsAt,
    endsAt: durationMs ? startsAt + durationMs : 0,
    timezone: 'America/Los_Angeles',
    location: '',
    showAttendees: true,
    shareable: false,
    requiresApproval: false,
    capacity: 0,
    hosts: '[]',
    shareToken: '',
    createdBy: ME.did,
    goingCount: 0,
    createdAt: ago(10 * DAY),
    updatedAt: ago(2 * DAY),
    cancelled: false,
    ...opts,
  };
}

/** The next weekday at a given local hour, so events land at believable times. */
/** `hour`:00 on the day `daysAhead` from now, in the event's own time zone, so "meet at 9" reads 9:00 AM. */
function nextAt(daysAhead: number, hour: number, timeZone = 'America/Los_Angeles'): number {
  const fields = (t: number) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
        .formatToParts(t)
        .map((p) => [p.type, Number(p.value)]),
    );
  const day = fields(NOW + daysAhead * DAY);
  const guess = Date.UTC(day.year!, day.month! - 1, day.day!, hour);
  const seen = fields(guess);
  const offset = Date.UTC(seen.year!, seen.month! - 1, seen.day!, seen.hour!, seen.minute!) - guess;
  return guess - offset;
}

export const EV_WALK = eventRow(DOGS, '3lcevt0000a', 'Saturday Pack Walk', nextAt(((6 - new Date(NOW).getDay() + 7) % 7) || 7, 9), 75 * MIN, {
  description: 'Our weekly long loop around Laurelhurst Park. Meet by the east entrance. All dogs on leash until the off-leash area. Bring water and poop bags; we bring spare leashes.',
  bannerUrl: fx('park'),
  location: JSON.stringify({ name: 'Laurelhurst Park, east entrance', address: 'SE César E. Chávez Blvd & SE Oak St, Portland, OR 97214', url: 'https://www.openstreetmap.org/#map=17/45.5214/-122.6253' }),
  shareable: true,
  shareToken: 'k3J9xQ2mP7vR',
  goingCount: 18,
  hosts: JSON.stringify([PRIYA.did]),
});
export const EV_WORKDAY = eventRow(GARDEN, '3lcevt0000b', 'Fall Garden Workday', nextAt(5, 10), 3 * HOUR, {
  description: 'Putting the beds to bed: mulching, cover crops and fixing the compost bins. Gloves provided. Lunch at noon.',
  bannerUrl: fx('garden'),
  location: JSON.stringify({ name: 'Eastside Community Garden', address: '1520 SE Ash St, Portland, OR 97214' }),
  requiresApproval: true,
  capacity: 20,
  goingCount: 14,
});
export const EV_5K = eventRow(RUNNERS, '3lcevt0000c', 'Holiday Lights 5K', nextAt(12, 18), 90 * MIN, {
  description: 'An easy evening 5K past the best light displays in Laurelhurst. Hot chocolate after. Wear something that glows.',
  bannerUrl: fx('lights'),
  location: JSON.stringify({ name: 'Coava Coffee, Grand Ave', address: '1300 SE Grand Ave, Portland, OR 97214' }),
  capacity: 150,
  goingCount: 87,
  shareable: true,
  shareToken: 'p8Lw2Zr5Nq1T',
});
export const EV_PUPPY = eventRow(DOGS, '3lcevt0000d', 'Puppy Socialization Hour', nextAt(20, 17), 60 * MIN, {
  description: 'Gentle play for puppies under six months, supervised by a trainer.',
  showAttendees: false,
  goingCount: 9,
  location: JSON.stringify({ name: 'Laurelhurst Park, picnic shelter' }),
});
export const EV_QA = eventRow(RUNNERS, '3lcevt0000e', 'Marathon Q&A with Coach Dana', nextAt(8, 19, 'America/Chicago'), 60 * MIN, {
  timezone: 'America/Chicago',
  description: 'An online Q&A about training for your first marathon. Questions in advance in #general.',
  location: JSON.stringify({ name: 'Online', url: 'https://meet.example.com/run-club-qa' }),
  goingCount: 23,
});
export const EV_PAST = eventRow(RUNNERS, '3lcevt0000f', 'Turkey Trot Training Run', ago(10 * DAY), 90 * MIN, { goingCount: 41, location: JSON.stringify({ name: 'Eastbank Esplanade' }) });
export const EV_CANCELLED = eventRow(GARDEN, '3lcevt0000g', 'Seed Library Swap', nextAt(3, 14), 2 * HOUR, { cancelled: true, goingCount: 6, location: JSON.stringify({ name: 'Garden shed' }) });
export const EVENTS: EventRow[] = [EV_WALK, EV_WORKDAY, EV_5K, EV_PUPPY, EV_QA, EV_PAST, EV_CANCELLED];

function rsvp(e: EventRow, u: UserRow, status: string, opts: Partial<RsvpRow> = {}): RsvpRow {
  return { id: compositeId(e.uri, u.did), eventUri: e.uri, attendeeDid: u.did, status, isGuest: false, updatedAt: ago(DAY), checkedInAt: 0, checkedInBy: '', ...opts };
}

export const RSVPS: RsvpRow[] = [
  rsvp(EV_WALK, ME, 'going'),
  rsvp(EV_WALK, PRIYA, 'going', { checkedInAt: ago(6 * MIN), checkedInBy: ME.did }),
  rsvp(EV_WALK, JONAH, 'going'),
  rsvp(EV_WALK, THEO, 'going'),
  rsvp(EV_WALK, AMARA, 'interested'),
  rsvp(EV_WALK, SAM, 'going'),
  rsvp(EV_WALK, HANA, 'going', { isGuest: true }),
  rsvp(EV_WALK, FELIX, 'requested', { isGuest: true }),
  rsvp(EV_WALK, DIEGO, 'declined'),
  rsvp(EV_WORKDAY, ME, 'requested'),
  rsvp(EV_5K, ME, 'interested'),
  rsvp(EV_PAST, ME, 'going'),
];
export const MY_RSVPS = new Map(RSVPS.filter((r) => r.attendeeDid === ME.did).map((r) => [r.eventUri, r.status as 'going' | 'interested' | 'declined' | 'requested']));

export const MY_TICKET: TicketRow = {
  id: compositeId(EV_WALK.uri, ME.did),
  eventUri: EV_WALK.uri,
  attendeeDid: ME.did,
  code: 'DPT1.eyJlIjoiM2xjZXZ0MDAwMGEiLCJhIjoibTR5YTBrYWZvciJ9.Q2hlY2tJbk1lUGxlYXNlU2lnbmF0dXJl',
  issuedAt: ago(DAY),
};

// ----- Notifications ----------------------------------------------------------------------------

let nid = 100n;
function notification(kind: string, actor: UserRow | null, g: GroupRow | null, subjectUri: string, preview: string, createdAt: number, read = false): NotificationRow {
  return { id: nid--, recipientDid: ME.did, kind, actorDid: actor?.did ?? '', groupDid: g?.did ?? '', subjectUri, preview, createdAt, readAt: read ? createdAt + HOUR : 0, postUri: '' };
}

export const NOTIFICATIONS: NotificationRow[] = [
  notification('mention', JONAH, DOGS, P1.uri, 'Leashes are packed! I have two long lines too…', ago(12 * MIN)),
  notification('reply', AMARA, DOGS, c5.uri, "I'll take the shortcut with you, Rosie is 11.", ago(29 * MIN)),
  notification('eventRsvp', HANA, DOGS, EV_WALK.uri, 'Saturday Pack Walk', ago(50 * MIN)),
  notification('post', THEO, RUNNERS, POSTS[3]!.uri, POSTS[3]!.text.slice(0, 80), ago(90 * MIN)),
  notification('joinRequest', DIEGO, DOGS, DOGS.did, '', ago(2 * HOUR)),
  notification('chatMessage', PRIYA, null, 'chat-priya', '', ago(3 * HOUR)),
  notification('eventUpdated', THEO, RUNNERS, EV_5K.uri, 'Holiday Lights 5K', ago(5 * HOUR)),
  notification('eventCreated', THEO, RUNNERS, EV_5K.uri, 'Holiday Lights 5K', ago(9 * HOUR), true),
  notification('invite', LENA, TOOLS, TOOLS.did, '', ago(DAY), true),
  notification('eventRsvpDecision', AMARA, GARDEN, EV_WORKDAY.uri, 'Fall Garden Workday', ago(2 * DAY), true),
  notification('eventCancelled', AMARA, GARDEN, EV_CANCELLED.uri, 'Seed Library Swap', ago(3 * DAY), true),
  notification('roleChanged', AMARA, GARDEN, GARDEN.did, 'You are now a Volunteer', ago(4 * DAY), true),
  notification('eventReminder', null, DOGS, EV_WALK.uri, 'Saturday Pack Walk starts tomorrow at 9:00', ago(5 * DAY), true),
  notification('chatAdded', AMARA, null, 'chat-garden', '', ago(6 * DAY), true),
];

// ----- Admin data -------------------------------------------------------------------------------

export const JOIN_REQUESTS: JoinRequestInfo[] = [
  { member: summary(DIEGO), message: "Hi! I just moved to NE Glisan with my rescue greyhound, Pepper. She's very gentle and would love some walking buddies.", createdAt: ago(2 * HOUR) },
  { member: summary(HANA), message: '', createdAt: ago(DAY) },
  { member: summary(FELIX), message: 'Neighbor on 39th. Two corgis.', createdAt: ago(3 * DAY) },
];

export const INVITES: GroupInviteRow[] = [
  { id: compositeId(DOGS.did, ROSA.did), groupDid: DOGS.did, memberDid: ROSA.did, invitedBy: ME.did, message: '', createdAt: ago(2 * DAY), expiresAt: ahead(12 * DAY) },
  { id: compositeId(DOGS.did, HANA.did), groupDid: DOGS.did, memberDid: HANA.did, invitedBy: JONAH.did, message: '', createdAt: ago(5 * DAY), expiresAt: ahead(9 * DAY) },
];

export const MOD_QUEUE: ModSubject[] = [
  { subject: POSTS[5]!.uri, status: 'open', reportCount: 4, author: summary(BEN), excerpt: POSTS[5]!.text, hidden: true, updatedAt: ago(2 * DAY) },
  { subject: m9.uri, status: 'open', reportCount: 2, author: summary(BEN), excerpt: m9.text, hidden: true, updatedAt: ago(10 * MIN) },
  { subject: c10.uri, status: 'open', reportCount: 1, author: summary(JONAH), excerpt: c10.text, hidden: false, updatedAt: ago(5 * MIN) },
  { subject: BEN.did, status: 'open', reportCount: 3, author: summary(BEN), excerpt: 'Sends unsolicited sales messages to new members.', hidden: false, updatedAt: ago(HOUR) },
  { subject: POSTS[3]!.uri, status: 'resolved', reportCount: 1, author: summary(JONAH), excerpt: POSTS[3]!.text, hidden: false, updatedAt: ago(20 * HOUR) },
];

// ----- Encrypted chats --------------------------------------------------------------------------

function chatRow(id: string, kind: 'dm' | 'group', lastMessageAt: number, createdBy: UserRow = ME): ChatRow {
  return { id, kind, title: kind === 'group' ? 'ciphertext' : '', createdBy: createdBy.did, createdAt: ago(60 * DAY), keyEpoch: 2, messageSeq: 30, lastMessageAt, keyedEpoch: 2 };
}

export const CHATS: ChatPreview[] = [
  { chat: chatRow('chat-priya', 'dm', ago(3 * HOUR)), title: PRIYA.displayName, others: [PRIYA], lastMessage: { senderDid: PRIYA.did, text: 'Can you lead the shortcut group on Saturday?', createdAt: ago(3 * HOUR) }, unread: 1, muted: false },
  { chat: chatRow('chat-garden', 'group', ago(5 * HOUR), AMARA), title: 'Garden committee', others: [AMARA, SAM, HANA], lastMessage: { senderDid: HANA.did, text: 'I can order the mulch tomorrow.', createdAt: ago(5 * HOUR) }, unread: 0, muted: false },
  { chat: chatRow('chat-jonah', 'dm', ago(DAY)), title: JONAH.displayName, others: [JONAH], lastMessage: { senderDid: ME.did, text: 'Thanks for handling the spam account so fast.', createdAt: ago(DAY) }, unread: 0, muted: false },
  { chat: chatRow('chat-leaders', 'group', ago(4 * DAY)), title: 'Pack walk leaders', others: [PRIYA, JONAH, LENA], lastMessage: { senderDid: LENA.did, text: 'Rain plan: covered loop by the tennis courts.', createdAt: ago(4 * DAY) }, unread: 0, muted: true },
];

function chatMsg(seqN: number, sender: UserRow, text: string, createdAt: number, extra: Partial<ChatPayload> = {}, opts: Partial<ChatMessageView> = {}): ChatMessageView {
  return { seq: seqN, senderDid: sender.did, createdAt, deleted: false, payload: { v: 1, text, facets: buildFacets(text), ...extra }, ...opts };
}

export const CHAT_MESSAGES: ChatMessageView[] = [
  { seq: 20, senderDid: SAM.did, createdAt: ago(3 * DAY), deleted: false, payload: null },
  chatMsg(21, AMARA, 'Agenda for Thursday: mulch order, the broken hose bib, and the workday sign-up.', ago(2 * DAY)),
  chatMsg(22, ME, "I'll bring the sign-up sheet. Should we cap it at 20 again?", ago(2 * DAY - 5 * MIN)),
  chatMsg(23, AMARA, 'Yes, 20 worked well last time.', ago(2 * DAY - 7 * MIN), { replyTo: 22 }),
  chatMsg(24, SAM, '', ago(DAY), {}, { deleted: true, payload: null }),
  chatMsg(25, HANA, 'Here is the quote from the landscaping supply place:', ago(6 * HOUR), {
    media: [{ id: 'enc-1', kind: 'file', mime: 'application/pdf', size: 184_000, name: 'Mulch quote.pdf', key: 'k', nonce: 'n' }],
  }),
  chatMsg(26, HANA, 'I can order the mulch tomorrow.', ago(5 * HOUR)),
  chatMsg(27, ME, 'Perfect, go for it.', ago(MIN), {}, { pending: true }),
];

export const CHAT_MEMBERS: { user: UserRow; member: ChatMemberRow }[] = [AMARA, ME, SAM, HANA].map((u, i) => ({
  user: u,
  member: { id: compositeId('chat-garden', u.did), chatId: 'chat-garden', memberDid: u.did, role: i === 0 ? 'owner' : u === ME ? 'admin' : 'member', addedBy: AMARA.did, joinedAt: ago(60 * DAY), joinedSeq: 0, lastReadSeq: 26, muted: false },
}));

export const SAFETY_NUMBERS = [
  { user: AMARA, digits: '305217449816027335918462270143958126604873311925740186928510' },
  { user: SAM, digits: '771402938815560249317086624951038452716093384057112963047731', changed: true },
  { user: HANA, digits: '118360427795512034869271403356118092734455617200839455260374' },
];
