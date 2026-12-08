/**
 * Who may connect. The identity that publishes the module owns it (the API's service identity);
 * everyone else must hold a JWT from the configured issuer, for the configured audience, whose
 * subject is a DID. Each accepted connection records identity → DID for the views and reducers.
 */

import { ScheduleAt } from 'spacetimedb';
import { SenderError, t } from 'spacetimedb/server';
import spacetimedb, { sweepTimer } from './schema.ts';
import { isOwner, nowMs, parseStdbSubject, requireOwner } from './helpers.ts';

const SWEEP_INTERVAL_MICROS = 60n * 60n * 1_000_000n;
const DAY_MS = 24 * 60 * 60 * 1000;

export const init = spacetimedb.init((ctx) => {
  ctx.db.config.insert({ id: 0, owner: ctx.sender, issuer: '', audience: '' });
  ctx.db.sweepTimer.insert({ scheduledId: 0n, scheduledAt: ScheduleAt.interval(SWEEP_INTERVAL_MICROS) });
});

export const on_connect = spacetimedb.clientConnected((ctx) => {
  if (isOwner(ctx.db, ctx.sender)) return;
  const cfg = ctx.db.config.id.find(0);
  if (!cfg || !cfg.issuer || !cfg.audience) throw new SenderError('The database is not configured yet.');
  const jwt = ctx.senderAuth.jwt;
  if (!jwt) throw new SenderError('A Dog Park token is required.');
  // Compare exactly: the issuer string is part of the identity, so a trailing slash or a
  // different scheme is a different principal.
  if (jwt.issuer !== cfg.issuer) throw new SenderError('Token issuer not accepted.');
  if (!jwt.audience.includes(cfg.audience)) throw new SenderError('Token audience not accepted.');
  const who = parseStdbSubject(jwt.subject);
  if (!who) throw new SenderError('Token subject is not a DID.');
  // The subject names the person's last "sign out everywhere" (`stdbSubject`), so a token from
  // before it is a token for an identity that is nobody now, and is refused here. The identity
  // is what matters: a connection left open on a lost phone is never looked at again, and it
  // stays nobody because the person's next sign-in arrives under a different one.
  const signedOutAt = ctx.db.revocation.did.find(who.did)?.notBefore ?? 0;
  if (who.signedOutAt !== signedOutAt) throw new SenderError('Sign in again to continue.');
  const existing = ctx.db.identityMap.identity.find(ctx.sender);
  if (!existing) ctx.db.identityMap.insert({ identity: ctx.sender, did: who.did });
  else if (existing.did !== who.did) ctx.db.identityMap.identity.update({ identity: ctx.sender, did: who.did });
});

/** Sets which tokens the module accepts. Owner only; called after every publish. */
export const configure = spacetimedb.reducer({ issuer: t.string(), audience: t.string() }, (ctx, { issuer, audience }) => {
  requireOwner(ctx);
  if (!issuer || !audience) throw new SenderError('Issuer and audience are required.');
  const cfg = ctx.db.config.id.find(0);
  if (!cfg) throw new SenderError('The database has no config row.');
  ctx.db.config.id.update({ ...cfg, issuer, audience });
});

/** Drops expired sessions and secrets, and bookkeeping that has done its job. Runs on the schedule set in `init`. */
export const sweep_expired = spacetimedb.reducer({ onSchedule: sweepTimer }, { timer: sweepTimer.rowType }, (ctx) => {
  if (!ctx.sender.isEqual(ctx.databaseIdentity)) throw new SenderError('Scheduled only.');
  const now = nowMs(ctx);
  for (const row of [...ctx.db.appSession.iter()]) {
    if (row.expiresAt > 0 && row.expiresAt < now) ctx.db.appSession.tokenHash.delete(row.tokenHash);
  }
  for (const row of [...ctx.db.kvSecret.iter()]) {
    if (row.expiresAt > 0 && row.expiresAt < now) ctx.db.kvSecret.key.delete(row.key);
  }
  for (const row of [...ctx.db.chatSend.iter()]) {
    if (row.at < now - DAY_MS) ctx.db.chatSend.id.delete(row.id);
  }
  for (const row of [...ctx.db.chatQuota.iter()]) {
    if (row.windowStart < now - DAY_MS) ctx.db.chatQuota.did.delete(row.did);
  }
});
