/**
 * End-to-end check of the live gateway and the reconciler against the local atproto network
 * (`start.sh`): real OAuth sign-ins at the PDS, groups on the group host, records in spaces, and the
 * reconciler indexing them into an in-memory index.
 *
 *   ./scripts/atproto-dev/start.sh
 *   bun scripts/atproto-dev/e2e.ts
 *
 * Each step prints PASS or FAIL with what it saw; the script carries on after a failure where it
 * can, and exits non-zero if anything failed. It serves the OAuth client documents and the sync
 * endpoints on the API port the network's https front forwards to (8791 unless set otherwise).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveGateway, oauthRoutes } from '../../apps/api/src/atproto/live/index.ts';
import { guardedFetch } from '../../apps/api/src/embed/ssrf.ts';
import { passwordAgent } from '../../apps/api/src/atproto/live/agents.ts';
import { loadConfig } from '../../apps/api/src/config.ts';
import type { AuthMiddleware, Deps } from '../../apps/api/src/context.ts';
import { createLogger } from '../../apps/api/src/logger.ts';
import { createSecrets } from '../../apps/api/src/secrets.ts';
import { createReconciler, syncRoutes } from '../../apps/api/src/sync/index.ts';
import { createFakeMedia } from '../../apps/api/src/testing/fake-media.ts';
import { createMemoryIndex } from '../../apps/api/src/testing/memory-index.ts';
import { NSID, parsePoll, POLL_DURATION_MS, pollRecord, SELF, POWER_PERMISSIONS, spaceUri, tid, type SpaceRef } from '../../packages/shared/src/index.ts';

const DATA = join(import.meta.dir, '.data');
const net = JSON.parse(readFileSync(join(DATA, 'network.json'), 'utf8')) as {
  pds: string;
  groupHost: { url: string; did: string };
  apiPort: number;
  accounts: Record<string, { did: string; handle: string; password: string }>;
};
const env: Record<string, string> = { NODE_ENV: 'development', PORT: String(net.apiPort) };
for (const line of readFileSync(join(DATA, 'api.env'), 'utf8').split('\n')) {
  const at = line.indexOf('=');
  if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
}

const config = loadConfig(env);
const now = () => Date.now();
const index = createMemoryIndex();
const secrets = createSecrets(config.appSecret, now);
const log = createLogger();
const notifyHits: string[] = [];

// In production the PDSes of people who signed in with their own account are reached through
// `guardedFetch`'s checks, and the servers configured here are not. Nothing here is on the public
// internet, so the checks are run on every call instead, with this machine let through.
const outward = guardedFetch(new Set(), { allow: (host) => host === 'localhost' });
const gateway = await createLiveGateway({ config, index, secrets, log, now }, { notifyEndpoint: `http://localhost:${net.apiPort}`, outward });
const media = createFakeMedia(index, config.publicUrl);
const deps: Deps = { config, index, gateway, secrets, media, log, now };
const reconciler = createReconciler(deps);
const noAuth = {} as AuthMiddleware; // the OAuth documents and sync endpoints need no viewer
const oauthApp = oauthRoutes(deps, noAuth);
const syncApp = syncRoutes(deps, reconciler);

const server = Bun.serve({
  port: net.apiPort,
  hostname: '127.0.0.1',
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.startsWith('/oauth/')) return oauthApp.fetch(req);
    if (path.startsWith('/xrpc/')) {
      notifyHits.push(path);
      return syncApp.fetch(req);
    }
    return new Response('not found', { status: 404 });
  },
});

// ----- Reporting ---------------------------------------------------------------------------

let failed = 0;
async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const out = await fn();
    console.log(`PASS ${name}`);
    return out;
  } catch (e) {
    failed++;
    const err = e as Error & { code?: string; cause?: unknown };
    const cause = err.cause instanceof Error ? ` <- ${err.cause.message}` : '';
    console.log(`FAIL ${name}: ${err.code ? `${err.code} ` : ''}${err.message}${cause}`);
    return undefined;
  }
}
function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

// ----- Headless OAuth at the PDS -----------------------------------------------------------

/** Signs `name` in at the PDS's own sign-in API, as its web page would, and approves the request. */
async function signIn(name: string) {
  const account = net.accounts[name]!;
  const state = `e2e-${name}-${Date.now()}`;
  const authorizeUrl = await gateway.authorizeUrl({ identifier: account.handle, mode: 'signin', state });
  const issuer = new URL(authorizeUrl).origin;
  const cookies = new Map<string, string>();
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair!.indexOf('=');
      cookies.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1).trim());
    }
  };
  const cookieHeader = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const page = await fetch(authorizeUrl, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' }, redirect: 'manual' });
  keep(page);
  await page.text();
  check(page.status === 200, `authorize page answered ${page.status}`);
  const api = async (endpoint: string, body: unknown) => {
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
        cookie: cookieHeader(),
      },
      body: JSON.stringify(body),
    });
    keep(res);
    const json = (await res.json()) as Record<string, unknown>;
    check(res.ok, `${endpoint} answered ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const signedIn = await api('/sign-in', { locale: 'en', identifier: account.handle, password: account.password, remember: true });
  const did = (signedIn.account as { sub?: string } | undefined)?.sub ?? account.did;
  const consent = await api('/consent', { did });
  check(typeof consent.url === 'string', 'consent gave no redirect');
  // The redirect page carries what the browser would bring back to our callback.
  const redirect = new URL(consent.url as string).searchParams;
  check(redirect.get('code'), `no code in ${consent.url}`);
  const params = new URLSearchParams();
  for (const key of ['code', 'state', 'iss']) params.set(key, redirect.get(key) ?? '');
  const done = await gateway.completeAuthorization(params);
  check(done.did === account.did, `signed in as ${done.did}, wanted ${account.did}`);
  check(done.state === state, 'state did not round-trip');
  return done;
}

// ----- The run -----------------------------------------------------------------------------

const A = net.accounts;
const suffix = Date.now().toString(36).slice(-5);
const board = (g: string): SpaceRef => ({ authority: g, type: NSID.boardSpace, skey: SELF });
const events = (g: string): SpaceRef => ({ authority: g, type: NSID.eventsSpace, skey: SELF });
const settings = (visibility: 'public' | 'private') => ({
  $type: NSID.settings,
  visibility,
  listed: visibility === 'public',
  updatedAt: new Date().toISOString(),
});

try {
  for (const name of ['alice', 'bob', 'carol']) await step(`OAuth sign-in as ${name}`, () => signIn(name));
  await step('hasSession after sign-in', async () => check(await gateway.hasSession(A.alice!.did), 'no session'));
  await step('handleOf / resolveHandle', async () => {
    check((await gateway.handleOf(A.bob!.did)) === A.bob!.handle, 'handleOf');
    check((await gateway.resolveHandle(A.bob!.handle)) === A.bob!.did, 'resolveHandle');
  });
  await step('putProfile', async () => {
    const out = await gateway.putProfile(A.bob!.did, { $type: NSID.profile, displayName: 'Bob', createdAt: new Date().toISOString() });
    check(out.uri.startsWith('at://'), out.uri);
  });

  await step('checkGroupAddress', async () => {
    const out = await gateway.checkGroupAddress(`park-${suffix}`);
    check(out.available, 'address not available');
  });

  const pub = await step('createGroup (public, open)', async () => {
    const s = await gateway.createGroup({
      actor: A.alice!.did,
      name: 'Bernal Dogs',
      address: `park-${suffix}`,
      description: 'Dogs of Bernal Heights',
      joinPolicy: 'open',
      isPublic: true,
      settings: settings('public'),
    });
    check(s.boardPublic, 'board not public');
    check(s.joinPolicy === 'open', `joinPolicy ${s.joinPolicy}`);
    const svc = s.members.find((m) => m.did === A.dogpark!.did);
    check(svc?.roles.includes('dogpark-app') && svc.confirmed, `service member: ${JSON.stringify(svc)}`);
    check(s.members.find((m) => m.did === A.alice!.did)?.roles.includes('admin'), 'alice not admin');
    return s;
  });
  const priv = await step('createGroup (private, approval)', async () => {
    const s = await gateway.createGroup({
      actor: A.alice!.did,
      name: 'Secret Pack',
      address: `pack-${suffix}`,
      description: '',
      joinPolicy: 'approval',
      isPublic: false,
      settings: settings('private'),
    });
    check(!s.boardPublic, 'board public');
    return s;
  });
  const g = pub?.did ?? '';
  const p = priv?.did ?? '';
  if (!g || !p) throw new Error('No groups to carry on with.');

  await step('reconcileGroup indexes the group, roles and members', async () => {
    await reconciler.reconcileGroup(g);
    const row = index.getGroup(g);
    check(row && row.visibility === 'public' && row.joinPolicy === 'open', JSON.stringify(row));
    check(index.getMembership(g, A.dogpark!.did), 'service membership missing');
    check(index.getRole(g, 'dogpark-app')?.isBot, 'bot role missing');
  });

  await step('bob joins the open group', async () => check((await gateway.requestJoin({ actor: A.bob!.did, groupDid: g })) === 'admitted', 'not admitted'));
  await step('carol asks to join the approval group (pending)', async () =>
    check((await gateway.requestJoin({ actor: A.carol!.did, groupDid: p, message: 'Woof' })) === 'pending', 'not pending'),
  );
  await step('listJoinRequests shows carol', async () => {
    const list = await gateway.listJoinRequests({ actor: A.alice!.did, groupDid: p });
    check(list.some((r) => r.memberDid === A.carol!.did && r.message === 'Woof'), JSON.stringify(list));
  });
  await step('approving bob, who never asked, is refused', async () => {
    try {
      await gateway.decideJoinRequest({ actor: A.alice!.did, groupDid: p, memberDid: A.bob!.did, approve: true });
    } catch (e) {
      check((e as { code?: string }).code === 'NotFound', `wrong error ${(e as Error).message}`);
      check(!(await gateway.readGroup(p))?.members.some((m) => m.did === A.bob!.did), 'bob was made a member');
      return;
    }
    throw new Error('bob was approved without asking');
  });
  await step('approve carol, and carol confirms', async () => {
    await gateway.decideJoinRequest({ actor: A.alice!.did, groupDid: p, memberDid: A.carol!.did, approve: true });
    check((await gateway.requestJoin({ actor: A.carol!.did, groupDid: p })) === 'admitted', 'carol not admitted');
    const s = await gateway.readGroup(p);
    check(s?.members.find((m) => m.did === A.carol!.did)?.confirmed, 'carol not confirmed');
  });
  await step('invite bob to the private group, bob accepts', async () => {
    await gateway.invite({ actor: A.alice!.did, groupDid: p, memberDid: A.bob!.did, message: 'Come along' });
    check((await gateway.respondToInvite({ actor: A.bob!.did, groupDid: p, accept: true })) === 'admitted', 'not admitted');
  });
  await step('invite then revoke, and decline', async () => {
    await gateway.invite({ actor: A.alice!.did, groupDid: g, memberDid: A.carol!.did });
    await gateway.revokeInvite({ actor: A.alice!.did, groupDid: g, memberDid: A.carol!.did });
    await gateway.invite({ actor: A.alice!.did, groupDid: g, memberDid: A.carol!.did });
    check((await gateway.respondToInvite({ actor: A.carol!.did, groupDid: g, accept: false })) === 'declined', 'not declined');
  });
  await step('carol joins the open group', async () => check((await gateway.requestJoin({ actor: A.carol!.did, groupDid: g })) === 'admitted', 'not admitted'));

  // Content.
  // Bob is in the Mission, inside the area set below; Carol has shared no location.
  await index.putUserPrivate({ did: A.bob!.did, zip: '', zipUpdatedAt: 0, onboarded: true, keyBackup: '', location: JSON.stringify({ latitude: 37.76, longitude: -122.42, at: now() }) });
  const post = await step('bob posts on the board', () =>
    gateway.putRecord({ actor: A.bob!.did, space: board(g), collection: NSID.post, rkey: tid(), record: { text: 'Who is at the park?', createdAt: new Date().toISOString() } }),
  );
  const comment = await step('carol comments', () =>
    gateway.putRecord({ actor: A.carol!.did, space: board(g), collection: NSID.comment, rkey: tid(), record: { text: 'Me and Rex!', post: post?.uri, createdAt: new Date().toISOString() } }),
  );
  await step('reconcileSpace(board) indexes the post and comment', async () => {
    await reconciler.reconcileSpace(board(g));
    check(index.allPosts().some((r) => r.uri === post?.uri && r.authorDid === A.bob!.did), `posts: ${JSON.stringify(index.allPosts().map((r) => r.uri))}`);
    const c = await index.getComment(comment?.uri ?? '');
    check(c && c.postUri === post?.uri && c.depth === 0, JSON.stringify(c));
  });
  await step('a poll survives the PDS and is indexed with its closing time', async () => {
    const createdAt = Date.now();
    const options = ['Holly', 'Dolores'];
    const written = await gateway.putRecord({ actor: A.bob!.did, space: board(g), collection: NSID.post, rkey: tid(), record: { text: 'Which park?', poll: pollRecord({ options, endsAt: createdAt + POLL_DURATION_MS }), createdAt: new Date(createdAt).toISOString() } });
    await reconciler.reconcileSpace(board(g));
    const row = await index.getPost(written.uri);
    check(row && JSON.stringify(parsePoll(row.poll)) === JSON.stringify({ options, endsAt: createdAt + POLL_DURATION_MS }) && row.pollTally === '[0,0]', JSON.stringify(row));
  });

  const channel = await step('alice makes a channel', () =>
    gateway.createChannel({ actor: A.alice!.did, groupDid: g, skey: tid(), info: { $type: NSID.channelInfo, name: 'general', createdAt: new Date().toISOString() }, readRoles: [] }),
  );
  const message = await step('bob writes in the channel', () =>
    gateway.putRecord({ actor: A.bob!.did, space: channel!, collection: NSID.message, rkey: tid(), record: { text: 'Hi all', createdAt: new Date().toISOString() } }),
  );
  await step('reconcile indexes the channel and message', async () => {
    await reconciler.reconcileGroup(g);
    const row = index.getChannel(spaceUri(channel!));
    check(row?.name === 'general', JSON.stringify(row));
    await reconciler.reconcileSpace(channel!);
    check(await index.getChannelMessage(message?.uri ?? ''), 'message not indexed');
  });

  const event = await step('alice makes an event', () =>
    gateway.putEvent({
      actor: A.alice!.did,
      groupDid: g,
      rkey: tid(),
      record: {
        $type: NSID.event,
        name: 'Saturday romp',
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        timezone: 'America/Los_Angeles',
        location: { name: 'Bernal Hill', latitude: '37.7436', longitude: '-122.4140' } as never,
        showAttendees: true,
        shareable: false,
        createdAt: new Date().toISOString(),
      },
    }),
  );
  await step('reconcileSpace(events) indexes the event', async () => {
    await reconciler.reconcileSpace(events(g));
    const row = index.getEvent(event?.uri ?? '');
    check(row?.name === 'Saturday romp' && row.location.includes('37.7436'), JSON.stringify(row));
  });

  await step('alice saves settings and a flair', async () => {
    await gateway.putSettings({ actor: A.alice!.did, groupDid: g, record: { ...settings('public'), area: { latitude: '37.76', longitude: '-122.42', radiusMeters: 5000, unit: 'km' } } });
    await gateway.putFlair({ actor: A.alice!.did, groupDid: g, roleId: 'member', record: { $type: NSID.flair, color: 'mint', emoji: '🐕' } });
    await reconciler.reconcileSpace(board(g));
    const row = index.getGroup(g);
    check(JSON.parse(row?.area || '{}').radiusMeters === 5000, JSON.stringify(row));
    check(index.getRole(g, 'member')?.color === 'mint', 'flair not indexed');
  });

  await step('a post, comment and message from outside the area are not indexed', async () => {
    const at = new Date().toISOString();
    const out = await gateway.putRecord({ actor: A.carol!.did, space: board(g), collection: NSID.post, rkey: tid(), record: { text: 'I live elsewhere', createdAt: at } });
    const reply = await gateway.putRecord({ actor: A.carol!.did, space: board(g), collection: NSID.comment, rkey: tid(), record: { text: 'Me too', post: post?.uri, createdAt: at } });
    const said = await gateway.putRecord({ actor: A.carol!.did, space: channel!, collection: NSID.message, rkey: tid(), record: { text: 'Hello from afar', createdAt: at } });
    await reconciler.reconcileSpace(board(g));
    await reconciler.reconcileSpace(channel!);
    check(!index.allPosts().some((r) => r.uri === out.uri), 'carol post indexed despite the area');
    check(!(await index.getComment(reply.uri)), 'carol comment indexed despite the area');
    check(!(await index.getChannelMessage(said.uri)), 'carol message indexed despite the area');
    // What she wrote before the area stays.
    check(await index.getComment(comment?.uri ?? ''), 'an earlier comment was unindexed');
  });

  await step('a malformed post is skipped, not thrown on', async () => {
    const out = await gateway.putRecord({ actor: A.bob!.did, space: board(g), collection: NSID.post, rkey: tid(), record: { text: 42, createdAt: 'yesterday' } as never });
    await reconciler.reconcileSpace(board(g));
    check(!index.allPosts().some((r) => r.uri === out.uri), 'malformed post indexed');
  });

  await step('alice makes a moderator role and gives it to bob', async () => {
    await gateway.putRole({
      actor: A.alice!.did,
      groupDid: g,
      role: { roleId: 'moderator', displayName: 'Moderator', description: 'Keeps the peace', permissions: [...POWER_PERMISSIONS.moderate, ...POWER_PERMISSIONS.manageEvents], canAssign: [] },
    });
    await gateway.setMemberRoles({ actor: A.alice!.did, groupDid: g, memberDid: A.bob!.did, roles: ['member', 'moderator'] });
    await reconciler.reconcileGroup(g);
    const role = index.getRole(g, 'moderator');
    check(role && JSON.parse(role.powers).includes('moderate'), JSON.stringify(role));
    check(JSON.parse(index.getMembership(g, A.bob!.did)?.roles ?? '[]').includes('moderator'), 'bob lacks the role');
  });

  await step('bob (moderator) takes carol\'s comment and his own post down', async () => {
    await gateway.setTakedown({ actor: A.bob!.did, groupDid: g, uri: comment!.uri, hidden: true });
    check((await gateway.readTakedowns(board(g))).has(comment!.uri), 'label not read back');
    await gateway.setTakedown({ actor: A.bob!.did, groupDid: g, uri: post!.uri, hidden: true });
    await reconciler.reconcileSpace(board(g));
    check((await index.getComment(comment!.uri))?.hidden, 'comment not hidden');
    check((await index.getPost(post!.uri))?.hidden, 'post not hidden');
  });
  await step('bob (moderator, manageEvents) edits the event via the policy grant', async () => {
    await gateway.putEvent({
      actor: A.bob!.did,
      groupDid: g,
      rkey: event!.uri.split('/').pop()!,
      record: { $type: NSID.event, name: 'Sunday romp', startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), timezone: 'America/Los_Angeles', showAttendees: true, shareable: true, createdAt: new Date().toISOString() },
    });
  });
  await step('carol (member) cannot write settings', async () => {
    try {
      await gateway.putSettings({ actor: A.carol!.did, groupDid: g, record: settings('public') });
    } catch (e) {
      check((e as { code?: string }).code === 'Forbidden', `wrong error ${(e as Error).message}`);
      return;
    }
    throw new Error('carol wrote settings');
  });
  await step('show the comment again', async () => {
    await gateway.setTakedown({ actor: A.bob!.did, groupDid: g, uri: comment!.uri, hidden: false });
    await gateway.setTakedown({ actor: A.bob!.did, groupDid: g, uri: post!.uri, hidden: false });
    await reconciler.reconcileSpace(board(g));
    check(!(await index.getPost(post!.uri))?.hidden, 'post still hidden');
    check(!(await index.getComment(comment!.uri))?.hidden, 'comment still hidden');
  });

  await step('report, mod queue, resolve', async () => {
    await gateway.submitReport({ actor: A.carol!.did, groupDid: g, subject: post!.uri, reason: 'spam', text: 'Selling leashes' });
    const queue = await gateway.listModQueue({ actor: A.alice!.did, groupDid: g });
    check(queue.some((q) => q.subject === post!.uri && q.status === 'open'), JSON.stringify(queue));
    await gateway.resolveModSubject({ actor: A.alice!.did, groupDid: g, subject: post!.uri });
    const after = await gateway.listModQueue({ actor: A.alice!.did, groupDid: g });
    check(after.some((q) => q.subject === post!.uri && q.status === 'resolved'), JSON.stringify(after));
  });

  await step('bob deletes his post; the reconciler drops it', async () => {
    await gateway.deleteRecord({ actor: A.bob!.did, ref: { ...board(g), repo: A.bob!.did, collection: NSID.post, rkey: post!.uri.split('/').pop()! } });
    await reconciler.reconcileSpace(board(g));
    check(!index.allPosts().some((r) => r.uri === post!.uri), 'post still indexed');
  });

  await step('updateGroup (name, private, invite-only)', async () => {
    await gateway.updateGroup({ actor: A.alice!.did, groupDid: g, name: 'Bernal Hill Dogs', isPublic: false, joinPolicy: 'invite' });
    const s = await gateway.readGroup(g);
    check(s?.displayName === 'Bernal Hill Dogs' && !s.boardPublic && s.joinPolicy === 'invite', JSON.stringify({ n: s?.displayName, p: s?.boardPublic, j: s?.joinPolicy }));
  });

  await step('channel with a role and its update', async () => {
    await gateway.updateChannel({ actor: A.alice!.did, space: channel!, readRoles: ['moderator'], info: { $type: NSID.channelInfo, name: 'mods', createdAt: new Date().toISOString() } });
    const s = await gateway.readGroup(g);
    const ch = s?.channels.find((c) => c.space.skey === channel!.skey);
    check(ch && ch.readRoles.join() === 'moderator', JSON.stringify(ch));
  });

  await step('delete the role (taken off bob first)', async () => {
    await gateway.deleteRole({ actor: A.alice!.did, groupDid: g, roleId: 'moderator' });
    await reconciler.reconcileGroup(g);
    check(!index.getRole(g, 'moderator'), 'role still indexed');
  });

  await step('remove a member, and leave', async () => {
    await gateway.removeMember({ actor: A.alice!.did, groupDid: g, memberDid: A.carol!.did });
    await gateway.leaveGroup({ actor: A.bob!.did, groupDid: p });
    await reconciler.reconcileGroup(g);
    check(!index.getMembership(g, A.carol!.did), 'carol still a member');
  });

  await step('listServiceGroups includes both groups', async () => {
    const list = await gateway.listServiceGroups();
    check(list.includes(g) && list.includes(p), JSON.stringify(list));
  });

  await step('the group host confirmed our notify registration and notified us', async () => {
    for (let i = 0; i < 20 && !notifyHits.some((h) => h.endsWith('notifySpaceUpdate')); i++) await Bun.sleep(500);
    check(notifyHits.some((h) => h.endsWith('confirmRegistration')), `hits: ${JSON.stringify(notifyHits)}`);
    check(notifyHits.some((h) => h.endsWith('notifySpaceUpdate')), `hits: ${JSON.stringify(notifyHits)}`);
  });

  await step('delete the channel and the private group', async () => {
    await gateway.deleteChannel({ actor: A.alice!.did, space: channel! });
    await gateway.deleteGroup({ actor: A.alice!.did, groupDid: p });
    check((await gateway.readGroup(p)) === null, 'group still readable');
    await reconciler.reconcileGroup(p);
    check(!index.getGroup(p), 'group still indexed');
  });

  await step('the sweep restores a group the index lost', async () => {
    await index.deleteGroup(g);
    const sweeper = createReconciler(deps, { sweepIntervalMs: 60_000 });
    sweeper.start(); // first sweep five seconds after start
    try {
      for (let i = 0; i < 40 && !(index.getGroup(g) && index.listChannels(g).length === 0 && index.getEvent(event!.uri)); i++) await Bun.sleep(500);
    } finally {
      sweeper.stop();
    }
    check(index.getGroup(g)?.name === 'Bernal Hill Dogs', JSON.stringify(index.getGroup(g)));
    check(index.getEvent(event!.uri)?.name === 'Sunday romp', 'event not restored');
  });

  await step('signOut ends the session', async () => {
    await gateway.signOut(A.carol!.did);
    check(!(await gateway.hasSession(A.carol!.did)), 'session still there');
  });

  // The service account's password session is separate from OAuth: check it can be made again.
  await step('service account session', async () => {
    const agent = await passwordAgent(net.pds, A.dogpark!.handle, A.dogpark!.password);
    check(agent.did === A.dogpark!.did, agent.did);
  });
} catch (e) {
  failed++;
  console.log(`STOP ${(e as Error).message}`);
} finally {
  server.stop(true);
}

console.log(failed === 0 ? '\nAll steps passed.' : `\n${failed} step(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
