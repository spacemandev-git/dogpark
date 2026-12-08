/**
 * An end-to-end check of a local stack, through the same code the apps run.
 *
 *   bun run smoke            while `bun run dev` is up (made-up accounts, no atproto servers)
 *   bun run smoke --live     against an API on the live gateway and the local atproto network
 *
 * It drives `@dogpark/client-core` (the real API client, the real SpacetimeDB connection and the
 * real crypto) as four people, and checks that what one person does reaches the others through
 * their realtime stores. The unit tests cover each part against fakes; this is the one place the
 * parts are checked against each other.
 *
 * Without `--live` it signs in through `/api/auth/dev-login`, which exists only with `DEV_AUTH=1`.
 * With it, it makes four accounts on the local PDS of `scripts/atproto-dev` and signs each in the
 * way the mobile app does: the API's sign-in page, the PDS's own sign-in and consent, and the
 * `dogpark://auth` link back. Then everything a group does really happens on the group host.
 * CLAUDE.md lists the commands that start that stack. Neither mode can reach a deployment: one
 * needs `DEV_AUTH`, the other an open PDS on localhost.
 *
 * Every run uses fresh handles and group addresses, so it can be repeated against the same stack.
 *
 *   API_URL   where the API listens (default http://localhost:8787, or with `--live` the port
 *             the local network was started for, which is where `bun run dev --live` listens)
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// By path, as the other scripts here do: the repository root is not itself a workspace package.
import { createDogPark, isApiError, waitFor, type DogPark, type PickedFile, type Platform } from '../packages/client-core/src/index.ts';
import { connectRealtime } from '../packages/stdb/src/index.ts';
import type { LatLng } from '../packages/shared/src/index.ts';

type Store<T> = Parameters<typeof waitFor<T>>[0];

const RUN = Math.random().toString(36).slice(2, 8);
const LIVE = process.argv.includes('--live');
/** The local network, from the state file `scripts/atproto-dev/start.sh` writes. */
const NETWORK = LIVE ? localNetwork() : null;
const PDS_URL = NETWORK?.pds ?? '';
const API_URL = (process.env.API_URL ?? `http://localhost:${NETWORK?.apiPort ?? 8787}`).replace(/\/$/, '');
// Group writes are several calls to the group host each; give the live stack longer.
const WAIT_MS = LIVE ? 30_000 : 15_000;

function localNetwork(): { pds: string; apiPort: number } {
  try {
    return JSON.parse(readFileSync(join(import.meta.dir, 'atproto-dev/.data/network.json'), 'utf8')) as { pds: string; apiPort: number };
  } catch {
    console.error('The local atproto network is not running. Start it with ./scripts/atproto-dev/start.sh, then "bun run dev --live".');
    process.exit(1);
  }
}

/** How one person signs in: a made-up account of `DEV_AUTH`, or a real one on the local PDS. */
interface Login {
  handle: string;
  account: { did: string; password: string } | null;
}

// ----- A `Platform` for Bun: memory for storage, `fetch` for HTTP, nothing for the device parts ----

function memoryStore() {
  const map = new Map<string, string>();
  return {
    get: (key: string) => Promise.resolve(map.get(key) ?? null),
    set: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    remove: (key: string) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

function bunPlatform(login: Login): Platform {
  return {
    // Bearer, as the mobile app: a cookie jar would be one more thing between the test and the API.
    auth: 'bearer',
    pushPlatform: 'android',
    storage: memoryStore(),
    secureStorage: memoryStore(),
    async http(request) {
      // Copies give `fetch` and `File` bytes that own their buffer, which is all their types accept.
      let body: string | Uint8Array<ArrayBuffer> | FormData | undefined;
      if (typeof request.body === 'string') body = request.body;
      else if (request.body instanceof Uint8Array) body = new Uint8Array(request.body);
      else if (request.body) {
        const form = new FormData();
        for (const [key, value] of Object.entries(request.body.fields)) form.set(key, value);
        const { field, file } = request.body.file;
        form.set(field, new File([new Uint8Array(await file.bytes())], file.name, { type: file.type }));
        body = form;
      }
      const response = await fetch(request.url, { method: request.method, headers: request.headers, ...(body !== undefined ? { body } : {}) });
      return {
        status: response.status,
        header: (name) => response.headers.get(name),
        text: () => response.text(),
        bytes: async () => new Uint8Array(await response.arrayBuffer()),
      };
    },
    openAuth: (url) => (login.account ? approveSignIn(url, login.handle, login.account) : Promise.resolve(null)),
    openExternal: () => {},
    pickFiles: () => Promise.resolve([]),
    shrinkImage: () => Promise.reject(new Error('This script has no image encoder.')),
    registerPush: () => Promise.resolve(null),
    onAppState: () => () => {},
    // A script has no position: everyone shares theirs through the API, as onboarding and "Update" do.
    location: { permission: () => Promise.resolve('unsupported'), current: () => Promise.resolve(null) },
  };
}

// ----- Helpers ------------------------------------------------------------------------------------

function file(name: string, type: string, bytes: Uint8Array): PickedFile {
  return { name, type, size: bytes.length, bytes: () => Promise.resolve(bytes) };
}

/** `waitFor`, with the thing waited for and the store's last value in the failure. */
async function until<T>(store: Store<T>, test: (value: T) => boolean, what: string, timeoutMs = WAIT_MS): Promise<T> {
  let last: T | undefined;
  try {
    return await waitFor(
      store,
      (value) => {
        last = value;
        return test(value);
      },
      timeoutMs,
    );
  } catch {
    const shown = JSON.stringify(last, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))?.slice(0, 1200);
    throw new Error(`Timed out waiting for: ${what}\n    last value: ${shown}`);
  }
}

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`Expected: ${what}`);
}

/** Resolves with the error code an action was refused with, or fails if it went through. */
async function refusal(action: Promise<unknown>, what: string): Promise<string> {
  try {
    await action;
  } catch (error) {
    if (isApiError(error)) return error.code;
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error(`Expected to be refused: ${what}`);
}

let passed = 0;
async function step(name: string, run: () => Promise<void>): Promise<void> {
  const started = performance.now();
  try {
    await run();
  } catch (error) {
    console.log(`  FAIL  ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
  passed++;
  console.log(`  ok    ${name} (${Math.round(performance.now() - started)} ms)`);
}

interface Actor {
  name: string;
  did: string;
  handle: string;
  login: Login;
  dp: DogPark;
  platform: Platform;
}

const sessions: DogPark[] = [];

/** A new account on the local PDS, which lets anyone sign up. */
async function createAccount(name: string): Promise<Login> {
  const handle = `${name.toLowerCase()}-${RUN}.test`;
  const password = crypto.randomUUID();
  const res = await fetch(`${PDS_URL}/xrpc/com.atproto.server.createAccount`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle, email: `${name.toLowerCase()}-${RUN}@example.test`, password }),
  });
  if (!res.ok) throw new Error(`The PDS at ${PDS_URL} would not make ${handle}: ${res.status} ${await res.text()}`);
  const { did } = (await res.json()) as { did: string };
  return { handle, account: { did, password } };
}

/**
 * What a person does in the sign-in browser, without a browser: follows the API to their account
 * server, signs in and approves Dog Park there, and comes back with the link that reopens the app.
 */
async function approveSignIn(loginUrl: string, handle: string, account: { did: string; password: string }): Promise<string> {
  const start = await fetch(loginUrl, { redirect: 'manual' });
  const authorizeUrl = start.headers.get('location') ?? '';
  // The API ties the sign-in to the browser that started it with a cookie, which a browser brings back.
  const started = start.headers.getSetCookie().map((cookie) => cookie.split(';')[0] ?? '').join('; ');
  // A refusal comes straight back as the app link, with the reason in it.
  if (authorizeUrl.startsWith('dogpark:')) return authorizeUrl;
  check(start.status === 302 && authorizeUrl.startsWith('http'), `the API sends ${handle} to their account server (got ${start.status})`);
  const issuer = new URL(authorizeUrl).origin;

  const cookies = new Map<string, string>();
  const keep = (res: Response) => {
    for (const cookie of res.headers.getSetCookie()) {
      const pair = cookie.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };
  // The PDS's sign-in page refuses requests that do not look like a browser's navigation.
  const page = await fetch(authorizeUrl, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' }, redirect: 'manual' });
  keep(page);
  await page.text();
  check(page.status === 200, `the sign-in page opens (got ${page.status})`);
  const pdsApi = async (endpoint: string, body: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(`${issuer}/@atproto/oauth-provider/~api${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-dest': 'empty',
        origin: issuer,
        referer: authorizeUrl,
        'x-csrf-token': cookies.get('csrf-token') ?? '',
        cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
      },
      body: JSON.stringify(body),
    });
    keep(res);
    const json = (await res.json()) as Record<string, unknown>;
    check(res.ok, `the PDS accepts ${endpoint} (got ${res.status} ${JSON.stringify(json)})`);
    return json;
  };
  await pdsApi('/sign-in', { locale: 'en', identifier: handle, password: account.password, remember: true });
  const consent = await pdsApi('/consent', { did: account.did });
  check(typeof consent.url === 'string', 'approving gives the way back to Dog Park');

  // The PDS sends the browser to the API's public address; this script reaches the API directly.
  const back = new URL(consent.url).searchParams;
  const params = new URLSearchParams();
  for (const key of ['code', 'state', 'iss']) params.set(key, back.get(key) ?? '');
  const callback = await fetch(`${API_URL}/auth/callback?${params}`, { redirect: 'manual', headers: { cookie: started } });
  const appLink = callback.headers.get('location') ?? '';
  check(appLink.startsWith('dogpark://'), `the API hands back a link into the app (got ${callback.status} ${appLink})`);
  return appLink;
}

/**
 * One device: a client signed in as `login` and connected. A `platform` that already holds a
 * session (a copy of another device's) starts up signed in, without signing in again.
 */
async function openSession(login: Login, platform: Platform = bunPlatform(login)): Promise<DogPark> {
  const dp = createDogPark({ platform, apiBaseUrl: API_URL, connectRealtime });
  sessions.push(dp);
  await dp.init();
  if (dp.session.current.status !== 'signedIn') {
    if (login.account) await dp.session.signIn(login.handle);
    else await dp.session.signInDev(login.handle);
  }
  const state = dp.session.current;
  if (state.status !== 'signedIn') throw new Error(`${login.handle} could not sign in: ${state.status === 'signedOut' ? state.error : state.status}`);
  await dp.session.whenConnected();
  await until(dp.connection, (status) => status === 'connected', `the realtime connection of ${login.handle}`);
  return dp;
}

/** Places the run uses. The Mission is the centre of the area; Bob starts in New York. */
const PLACES = {
  mission: { latitude: 37.76, longitude: -122.42 },
  soma: { latitude: 37.778, longitude: -122.405 },
  newYork: { latitude: 40.713, longitude: -74.006 },
  chicago: { latitude: 41.882, longitude: -87.628 },
} satisfies Record<string, LatLng>;

async function signIn(name: string, location: LatLng): Promise<Actor> {
  const login: Login = LIVE ? await createAccount(name) : { handle: `${name.toLowerCase()}-${RUN}`, account: null };
  const platform = bunPlatform(login);
  const dp = await openSession(login, platform);
  const me = await dp.session.completeOnboarding({ displayName: name, location });
  check(me.onboarded && me.location?.latitude === location.latitude && me.location.longitude === location.longitude, `${name} is onboarded with their location`);
  return { name, did: me.did, handle: me.handle, login, dp, platform };
}

// A 1x1 PNG, the smallest real image the media pipeline can re-encode.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const PASSPHRASE = 'correct horse battery staple kennel';

// ----- The run ------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const health = await fetch(`${API_URL}/healthz`).catch(() => null);
  if (!health?.ok) throw new Error(`Nothing healthy answers at ${API_URL}. Start the stack with "bun run dev${LIVE ? ' --live' : ''}" first.`);
  console.log(`Dog Park smoke test against ${API_URL} (run ${RUN}, ${LIVE ? `live gateway, accounts on ${PDS_URL}` : 'development sign-in'})`);

  let alice!: Actor, bob!: Actor, carol!: Actor, dave!: Actor;
  await step('four people sign in, share where they are and connect', async () => {
    [alice, bob, carol, dave] = await Promise.all([signIn('Alice', PLACES.mission), signIn('Bob', PLACES.newYork), signIn('Carol', PLACES.mission), signIn('Dave', PLACES.chicago)]);
  });

  // ----- A public group: posts, comments, mentions, roles, channels, events, the area -------------

  let groupDid = '';
  await step('Alice creates a public group and Bob finds and joins it', async () => {
    const address = `walkers-${RUN}`;
    check((await alice.dp.groups.checkAddress(address)).available, 'the address is free');
    const group = await alice.dp.groups.create({ name: `Mission Dog Walkers ${RUN}`, address, description: 'Morning walks in the Mission.', visibility: 'public', joinPolicy: 'open', listed: true });
    groupDid = group.did;
    await until(alice.dp.groups.mine, (mine) => mine.data.some((g) => g.group.did === groupDid), "the group in Alice's groups");

    const found = await bob.dp.groups.search(`Walkers ${RUN}`);
    check(found.some((g) => g.did === groupDid), 'search finds the group by name');
    check((await bob.dp.groups.join(groupDid)) === 'admitted', 'an open group admits Bob at once');
    await until(bob.dp.groups.mine, (mine) => mine.data.some((g) => g.group.did === groupDid), "the group in Bob's groups");
    await until(alice.dp.groups.group(groupDid), (g) => g.data.members.some((m) => m.did === bob.did), 'Bob in the member list Alice sees');
  });

  let postUri = '';
  await step('a post with a mention reaches the other member, their home feed and their notifications', async () => {
    const content = alice.dp.composer.prepare(`Welcome @${bob.handle} to the pack`, [{ did: bob.did, handle: bob.handle }]);
    check(content.facets.length === 1, 'the mention became a facet');
    postUri = await alice.dp.feed.createPost(groupDid, content);
    // The author's name arrives a moment after the post: people are resolved by their own subscription.
    const posts = await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => p.data.posts.some((post) => post.uri === postUri && post.author.known), "the post and its author in Bob's view of the group");
    const post = posts.data.posts.find((p) => p.uri === postUri)!;
    check(post.author.did === alice.did && post.author.displayName === 'Alice', 'the post shows its author');
    check(post.facets.some((f) => JSON.stringify(f).includes(bob.did)), 'the post keeps the mention');
    await until(bob.dp.feed.home().feed, (f) => f.data.posts.some((item) => item.post.uri === postUri), "the post in Bob's home feed");
    await until(bob.dp.notifications.list, (n) => n.data.items.some((item) => item.kind === 'mention' && item.subjectUri === postUri), "Bob's mention notification");
  });

  await step('comments thread under a post', async () => {
    const comment = await bob.dp.feed.createComment(postUri, { text: 'Thanks! See you at 7.' });
    const reply = await alice.dp.feed.createComment(postUri, { text: 'Bring treats.', parentUri: comment });
    const thread = await until(alice.dp.feed.post(postUri), (t) => t.data.commentCount === 2, 'both comments in the thread');
    const top = thread.data.comments.find((c) => c.uri === comment);
    check(top && top.children.some((c) => c.uri === reply), 'the reply sits under the comment it answers');
    await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => p.data.posts.find((post) => post.uri === postUri)?.commentCount === 2, 'the comment count on the post');
  });

  await step('a poll: members vote, change and see the count, never who voted for what', async () => {
    const uri = await alice.dp.feed.createPost(groupDid, { text: 'Which park on Sunday?', poll: { options: ['Holly', 'Dolores', 'Alamo'] } });
    await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => !!p.data.posts.find((post) => post.uri === uri)?.poll, "the poll in Bob's view");
    await bob.dp.feed.vote(uri, 1);
    await alice.dp.feed.vote(uri, 1);
    await alice.dp.feed.vote(uri, 2);
    const seen = await until(bob.dp.feed.post(uri), (t) => t.data.post?.poll?.total === 2 && t.data.post.poll.myVote === 1, 'both votes, and Bob\'s own');
    check(JSON.stringify(seen.data.post!.poll!.options.map((o) => o.votes)) === '[0,1,1]', 'the count per option');
    await until(alice.dp.feed.post(uri), (t) => t.data.post?.poll?.myVote === 2, "Alice's own vote, changed");
    await bob.dp.feed.vote(uri, null);
    await until(alice.dp.feed.post(uri), (t) => t.data.post?.poll?.total === 1, 'a vote taken back');
    check((await refusal(alice.dp.feed.createPost(groupDid, { text: 'Pick one', poll: { options: ['Only'] } }), 'a poll with one option')) === 'InvalidRequest', 'a poll needs two options');
  });

  await step('a post carries an uploaded image, readable by a member', async () => {
    const media = await alice.dp.media.upload(file('park.png', 'image/png', PNG), { kind: 'group', id: groupDid }, 'A very small park').done;
    check(media.status === 'ready' && media.kind === 'image', 'the image was stored');
    const uri = await alice.dp.feed.createPost(groupDid, { text: 'The park this morning', mediaIds: [media.id] });
    const posts = await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => p.data.posts.some((post) => post.uri === uri), 'the post with the image');
    const shown = posts.data.posts.find((p) => p.uri === uri)!.media;
    check(shown.length === 1 && shown[0]!.id === media.id && shown[0]!.alt === 'A very small park', 'the post names the image and its alt text');
    const bytes = await fetch(bob.dp.media.url(media.id));
    check(bytes.ok && (bytes.headers.get('content-type') ?? '').startsWith('image/'), 'Bob can load the image');
    check((await fetch(`${API_URL}/media/${media.id}`)).status === 401, 'nobody loads it without signing in');

    // Deleting a post deletes the file it carried, not only the post.
    const gone = await alice.dp.media.upload(file('oops.png', 'image/png', PNG), { kind: 'group', id: groupDid }).done;
    const mistake = await alice.dp.feed.createPost(groupDid, { text: 'Posted by mistake', mediaIds: [gone.id] });
    await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => p.data.posts.some((post) => post.uri === mistake), 'the post to be deleted');
    check((await fetch(alice.dp.media.url(gone.id))).ok, 'its image loads while the post is up');
    await alice.dp.feed.deletePost(mistake);
    await until(bob.dp.feed.groupPosts(groupDid).posts, (p) => !p.data.posts.some((post) => post.uri === mistake), 'the post gone for Bob');
    check((await fetch(alice.dp.media.url(gone.id))).status === 404, 'the image of a deleted post is gone from the server');
    check((await fetch(bob.dp.media.url(media.id))).ok, 'and the image of the post that stayed is still there');
  });

  await step('a role gives a member a flair and a power', async () => {
    const roleId = await alice.dp.groups.saveRole(groupDid, { name: 'Pack Leader', color: 'mint', emoji: '🦴', powers: ['moderate'], canAssign: [] });
    await alice.dp.groups.setMemberRoles(groupDid, bob.did, [roleId]);
    const detail = await until(bob.dp.groups.group(groupDid), (g) => g.data.viewer.can.moderate, 'Bob holding the power to moderate');
    const member = detail.data.members.find((m) => m.did === bob.did)!;
    const flair = member.roles.find((r) => r.roleId === roleId);
    check(flair && flair.color === 'mint' && flair.emoji === '🦴', "the role's flair on Bob");
    check(!detail.data.viewer.can.manageGroup, 'a power not granted stays off');
  });

  await step('a moderator hides a post from members', async () => {
    const uri = await carolJoinsAndPosts();
    await bob.dp.moderation.hide(uri);
    await until(alice.dp.feed.groupPosts(groupDid).posts, (p) => p.data.posts.find((post) => post.uri === uri)?.hidden === true, 'the post marked hidden for an admin');
    check((await refusal(dave.dp.moderation.hide(postUri), 'hiding without the power')) === 'Forbidden', 'someone outside the group cannot moderate');
  });

  async function carolJoinsAndPosts(): Promise<string> {
    await carol.dp.groups.join(groupDid);
    await until(carol.dp.groups.mine, (mine) => mine.data.some((g) => g.group.did === groupDid), "the group in Carol's groups");
    return carol.dp.feed.createPost(groupDid, { text: 'Buy my dog treats' });
  }

  await step('a channel is a live chat for members', async () => {
    const channelId = await alice.dp.channels.create(groupDid, { name: 'lost-and-found', description: 'Leashes, balls, dogs.' });
    await until(bob.dp.channels.mine, (c) => c.data.some((g) => g.channels.some((channel) => channel.id === channelId)), "the channel in Bob's sidebar");
    const uri = await bob.dp.channels.send(channelId, { text: 'Found a red leash by the gate.' });
    const messages = await until(alice.dp.channels.messages(channelId).messages, (m) => m.data.messages.some((message) => message.uri === uri), "Bob's message in the channel");
    const seq = messages.data.messages.find((m) => m.uri === uri)!.seq;
    await until(alice.dp.channels.unreadTotal, (n) => n >= 1, "Alice's unread channel count");
    await alice.dp.channels.markRead(channelId, seq);
    await until(alice.dp.channels.unreadTotal, (n) => n === 0, 'the unread count cleared');
  });

  await step('an event: RSVP, a ticket, check-in by QR code, and a share link for a guest', async () => {
    const uri = await alice.dp.events.create(groupDid, {
      name: 'Saturday pack walk',
      description: 'Two laps of the park.',
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      timezone: 'America/Los_Angeles',
      location: { name: 'Dolores Park', address: '19th & Dolores St, San Francisco', latitude: 37.7596, longitude: -122.4269 },
      showAttendees: true,
      shareable: true,
    });
    await until(bob.dp.feed.home().feed, (f) => f.data.events.some((e) => e.uri === uri), "the event in Bob's home feed");
    const seen = await until(bob.dp.events.event(uri), (e) => e.data.event !== null, 'the event for Bob');
    check(seen.data.event!.location?.latitude === 37.7596, 'the location keeps its coordinates as numbers');

    const rsvp = await bob.dp.events.rsvp(uri, 'going');
    check(rsvp.status === 'going' && rsvp.ticketCode, 'going gives Bob a ticket');
    const mine = await until(bob.dp.events.event(uri), (e) => e.data.ticketCode !== null, "Bob's ticket through the realtime view");
    check(mine.data.ticketCode === rsvp.ticketCode, 'the same ticket code both ways');
    await until(alice.dp.events.event(uri), (e) => e.data.counts.going === 1 && e.data.rsvps.some((r) => r.attendee.did === bob.did), 'Bob on the attendee list');

    check((await refusal(bob.dp.events.checkIn(rsvp.ticketCode!), 'checking in without being an event admin')) === 'Forbidden', 'an attendee cannot check people in');
    const first = await alice.dp.events.checkIn(rsvp.ticketCode!);
    check(first.attendee.did === bob.did && first.alreadyCheckedInAt === null, 'the code checks Bob in');
    const second = await alice.dp.events.checkIn(rsvp.ticketCode!);
    check(second.alreadyCheckedInAt !== null, 'a second scan says the code was already used');
    await until(alice.dp.events.event(uri), (e) => e.data.counts.checkedIn === 1, 'the check-in count');

    const link = await alice.dp.events.shareLink(uri);
    const token = dave.dp.events.shareTokenFromUrl(link);
    check(token, 'the share link carries a token');
    const preview = await dave.dp.events.sharedPreview(token);
    check(preview.event.name === 'Saturday pack walk', 'someone outside the group can open the shared event');
    const guest = await dave.dp.events.rsvpShared(token, 'going');
    check(guest.status === 'going' && guest.ticketCode && guest.ticketCode !== rsvp.ticketCode, 'the guest gets their own ticket');
    await until(alice.dp.events.event(uri), (e) => e.data.counts.going === 2, 'the guest counted as going');
  });

  await step('an area stops posts and comments from outside it, and moving into it lifts that', async () => {
    await alice.dp.groups.update(groupDid, { area: { center: PLACES.mission, radiusMeters: 5000, unit: 'km' } });
    const blocked = await until(bob.dp.groups.group(groupDid), (g) => !g.data.viewer.posting.allowed, 'Bob told he may not post');
    check(blocked.data.viewer.posting.message, 'with a reason he can read');
    check((await refusal(bob.dp.feed.createPost(groupDid, { text: 'Hello from New York' }), 'posting from outside the area')) === 'OutsideArea', 'the API refuses the post');
    check((await refusal(bob.dp.feed.createComment(postUri, { text: 'Hello from New York' }), 'commenting from outside the area')) === 'OutsideArea', 'and the comment');
    await alice.dp.feed.createPost(groupDid, { text: 'Locals only this week.' });

    await bob.dp.session.updateLocation(PLACES.soma);
    await until(bob.dp.groups.group(groupDid), (g) => g.data.viewer.posting.allowed, 'Bob allowed after moving');
    await bob.dp.feed.createPost(groupDid, { text: 'Just moved to SoMa.' });
    await alice.dp.groups.update(groupDid, { area: null });
  });

  // ----- A private group: approval, and who may read ---------------------------------------------

  await step('a private group admits by approval and hides its posts and media from everyone else', async () => {
    const group = await alice.dp.groups.create({ name: `Puppy Class ${RUN}`, address: `puppies-${RUN}`, visibility: 'private', joinPolicy: 'approval', listed: true });
    const media = await alice.dp.media.upload(file('roster.png', 'image/png', PNG), { kind: 'group', id: group.did }).done;
    const uri = await alice.dp.feed.createPost(group.did, { text: 'Class roster attached.', mediaIds: [media.id] });

    // 404, not 403: the API does not say whether a file it will not show exists.
    check((await fetch(dave.dp.media.url(media.id))).status === 404, 'someone outside cannot load the image');
    check((await refusal(dave.dp.feed.createPost(group.did, { text: 'Let me in' }), 'posting without being a member')) === 'Forbidden', 'or post');

    check((await dave.dp.groups.join(group.did, 'I have a puppy!')) === 'pending', 'joining waits for approval');
    const requests = await until(alice.dp.groups.joinRequests(group.did), (r) => r.data.some((request) => request.member.did === dave.did), "Dave's request for the admin");
    check(requests.data.find((r) => r.member.did === dave.did)!.message === 'I have a puppy!', 'with his message');
    await until(alice.dp.notifications.list, (n) => n.data.items.some((item) => item.kind === 'joinRequest' && item.groupDid === group.did), 'the join request notification');
    const none = await until(dave.dp.feed.groupPosts(group.did).posts, (p) => p.status === 'ready', "Dave's view before approval");
    check(none.data.posts.length === 0, 'no posts before approval');

    await alice.dp.groups.decideJoinRequest(group.did, dave.did, true);
    await until(dave.dp.feed.groupPosts(group.did).posts, (p) => p.data.posts.some((post) => post.uri === uri), 'the posts once approved');
    check((await fetch(dave.dp.media.url(media.id))).ok, 'and the image');

    await alice.dp.groups.removeMember(group.did, dave.did);
    await until(dave.dp.feed.groupPosts(group.did).posts, (p) => p.status === 'ready' && p.data.posts.length === 0, 'the posts gone once removed');
    check((await fetch(dave.dp.media.url(media.id))).status === 404, 'and the image');
  });

  // ----- Encrypted chats --------------------------------------------------------------------------

  await step('everyone sets up encrypted chat with a recovery passphrase', async () => {
    await Promise.all([alice, bob, carol].map((a) => a.dp.e2ee.setup(PASSPHRASE)));
    for (const a of [alice, bob, carol]) await until(a.dp.e2ee.state, (s) => s.status === 'ready', `${a.name}'s key`);
  });

  await step('a 1:1 chat delivers a message only its two members can read', async () => {
    const chatId = await alice.dp.chats.openDm(bob.did);
    await alice.dp.chats.send(chatId, { text: 'Is Biscuit free on Sunday?' });
    const got = await until(bob.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.body.kind === 'message' && message.body.payload.text === 'Is Biscuit free on Sunday?'), "Alice's message, decrypted by Bob");
    check(got.data.messages.every((m) => m.sender.did === alice.did), 'from Alice');
    await bob.dp.chats.send(chatId, { text: 'He is. 10am?' });
    await until(alice.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.body.kind === 'message' && message.body.payload.text === 'He is. 10am?'), "Bob's reply, decrypted by Alice");
    check((await alice.dp.chats.openDm(bob.did)) === chatId, 'opening the same DM again finds the same chat');
    const outsider = await until(carol.dp.chats.chats, (c) => c.status === 'ready', "Carol's chats");
    check(!outsider.data.some((c) => c.id === chatId), 'nobody else sees the chat');
  });

  await step('a group chat: an encrypted file, then a removed member cannot read what follows', async () => {
    const chatId = await alice.dp.chats.createGroup('Sunday walk', [bob.did, carol.did]);
    const summary = await until(carol.dp.chats.chat(chatId), (c) => c !== null && c.titleStatus === 'ok', 'the chat and its decrypted title for Carol');
    check(summary!.title === 'Sunday walk' && summary!.members.length === 3, 'with its name and three members');

    const pdf = new TextEncoder().encode(`%PDF-1.4 vaccination record ${RUN}\n`.repeat(40));
    await alice.dp.chats.sendFiles(chatId, [file('vaccines.pdf', 'application/pdf', pdf)], { text: 'Vaccination record' });
    const got = await until(carol.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.body.kind === 'message' && (message.body.payload.media?.length ?? 0) === 1), 'the message with the file');
    const body = got.data.messages.find((m) => m.body.kind === 'message' && m.body.payload.media?.length)!.body;
    check(body.kind === 'message', 'a readable message');
    const ref = body.payload.media![0]!;
    const opened = await carol.dp.chats.openAttachment(ref);
    check(opened.length === pdf.length && opened.every((byte, i) => byte === pdf[i]), 'the file decrypts to what was sent');
    const stored = new Uint8Array(await (await fetch(carol.dp.media.url(ref.id))).arrayBuffer());
    check(stored.length >= pdf.length && !new TextDecoder('latin1').decode(stored).includes('vaccination record'), 'the server holds only ciphertext');

    await alice.dp.chats.removeMember(chatId, carol.did);
    await until(bob.dp.chats.chat(chatId), (c) => c !== null && c.members.length === 2, 'the chat down to two members');
    await alice.dp.chats.send(chatId, { text: 'After Carol left.' });
    await until(bob.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.body.kind === 'message' && message.body.payload.text === 'After Carol left.'), 'the later message, for Bob');
    const after = await until(carol.dp.chats.messages(chatId).messages, (m) => m.status === 'ready' || m.status === 'error', "Carol's view after removal");
    check(!after.data.messages.some((m) => m.body.kind === 'message' && m.body.payload.text === 'After Carol left.'), 'Carol cannot read what came after');
    check((await fetch(carol.dp.media.url(ref.id))).status === 404, "or load the chat's files any more");

    // Deleting the message deletes the encrypted file as well.
    const mine = await until(alice.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.body.kind === 'message' && (message.body.payload.media?.length ?? 0) === 1), "the file message, in Alice's own view");
    const sent = mine.data.messages.find((m) => m.body.kind === 'message' && m.body.payload.media?.length)!;
    check((await fetch(bob.dp.media.url(ref.id))).ok, 'Bob can still load the file before it is deleted');
    await alice.dp.chats.deleteMessage(chatId, sent.seq!);
    await until(bob.dp.chats.messages(chatId).messages, (m) => m.data.messages.some((message) => message.seq === sent.seq && message.body.kind === 'deleted'), 'the message shown as deleted to Bob');
    check((await fetch(bob.dp.media.url(ref.id))).status === 404, 'the file of a deleted message is gone from the server');
  });

  // What stays connected as Bob after he signs out everywhere; the step after next looks again.
  let lostPhone: Awaited<ReturnType<typeof connectRealtime>> | null = null;
  let lostPhoneChats = -1;
  await step('signing out everywhere cuts off every device and every open connection', async () => {
    // A second app on the same session, standing for the laptop Bob left open, and a bare
    // connection to the database holding his token, standing for a phone someone else has: no
    // app on it that would ask the API and find out.
    const laptopPlatform = bunPlatform(bob.login);
    await laptopPlatform.secureStorage.set('dogpark.session', (await bob.platform.secureStorage.get('dogpark.session')) ?? '');
    const laptop = await openSession(bob.login, laptopPlatform);
    const me = await bob.dp.session.refreshMe();
    const { token } = await bob.dp.api.call('GET /api/stdb/token');
    const database = { uri: me.stdb.uri, database: me.stdb.database, token: () => Promise.resolve(token) };
    lostPhone = await connectRealtime(database);
    lostPhone.subscribe('my_chats', [], (rows) => (lostPhoneChats = rows.length));
    const seen = () => lostPhoneChats;
    for (let waited = 0; seen() < 1 && waited < WAIT_MS; waited += 50) await Bun.sleep(50);
    check(seen() >= 1, "the lost phone reads Bob's chats while he is signed in");

    await bob.dp.signOutEverywhere();
    check(bob.dp.session.current.status === 'signedOut', 'the device Bob did it on is signed out');
    await until(laptop.session.session, (s) => s.status === 'signedOut', 'the laptop signed out by itself, with nothing tapped on it');
    for (let waited = 0; seen() !== 0 && waited < WAIT_MS; waited += 50) await Bun.sleep(50);
    check(seen() === 0, 'the lost phone reads nothing now');
    check((await refusal(lostPhone.call('mark_notifications_read', { upToId: 0n }), 'a reducer call from the lost phone')) !== '', 'and can do nothing');

    // The token it holds opens no new connection either, now or a moment later. (A token's age
    // tells the database nothing: it is swapped for a fresh one on the way in.)
    await Bun.sleep(1_200);
    let connected = false;
    const again = await connectRealtime(database);
    again.onStatus((status) => (connected ||= status === 'connected'));
    connected ||= again.status() === 'connected';
    await Bun.sleep(2_500);
    again.close();
    check(!connected, 'the old token is refused a new connection');
  });

  await step('a new device restores the key from the passphrase and reads old messages', async () => {
    const chatId = await alice.dp.chats.openDm(bob.did);
    // The same account on a new device: nothing in its storage. Bob signed out everywhere in the
    // step before, so this is also him signing in again, as someone new to the database.
    const dp = await openSession(bob.login);
    const state = await until(dp.e2ee.state, (s) => s.status === 'locked', 'the second device locked');
    check(state.status === 'locked' && state.hasBackup, 'with a backup to restore');
    const locked = await until(dp.chats.messages(chatId).messages, (m) => m.data.messages.length >= 2, 'the messages, unreadable');
    check(locked.data.messages.every((m) => m.body.kind === 'undecryptable' || m.body.kind === 'pending'), 'nothing readable before unlocking');
    check((await refusal(dp.e2ee.unlock('not the passphrase at all'), 'unlocking with the wrong passphrase')) !== '', 'a wrong passphrase is refused');
    await dp.e2ee.unlock(PASSPHRASE);
    await until(dp.chats.messages(chatId).messages, (m) => m.data.messages.filter((message) => message.body.kind === 'message').length >= 2, 'the old messages, readable after unlocking');
    // Bob being back does not bring the lost phone's connection back with him.
    await Bun.sleep(500);
    check(lostPhoneChats === 0, 'the lost phone still reads nothing after Bob signs in again');
    check((await refusal(lostPhone!.call('mark_notifications_read', { upToId: 0n }), 'a reducer call from the lost phone')) !== '', 'and still can do nothing');
    lostPhone!.close();
    bob.dp = dp;
  });

  await step('leaving a group removes it and its posts from the home feed', async () => {
    await bob.dp.groups.leave(groupDid);
    await until(bob.dp.groups.mine, (mine) => !mine.data.some((g) => g.group.did === groupDid), "the group gone from Bob's groups");
    await until(bob.dp.feed.home().feed, (f) => f.status === 'ready' && !f.data.posts.some((item) => item.post.groupDid === groupDid), "its posts gone from Bob's home feed");
  });
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  if (passed === 0) console.error(error instanceof Error ? error.message : error);
}
for (const dp of sessions) dp.dispose();
console.log(failed ? `\nFailed after ${passed} passing steps.` : `\nAll ${passed} steps passed.`);
// Open sockets would keep Bun alive; everything worth waiting for has been awaited.
process.exit(failed ? 1 : 0);
