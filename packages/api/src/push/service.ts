/**
 * Delivers a push for each notification and chat message the index reports, to every device the
 * recipient registered. Failures are retried a few times and then dropped; a device whose push
 * service says its token is gone (404 or 410: the browser unsubscribed, as signing out on the site
 * does) is forgotten. Nothing here may throw into the index's listener.
 *
 * A device is not tied to a site session, so ending one session cannot find its device here: the
 * browser that signs out unregisters itself first. Ending every session does reach here
 * (`forgetDevicesOf`, called by the site's sign-out hook).
 */

import { chatMutedAt, RAW_PATHS, readNotifySettings, type ChatNotifySettings } from '@dogpark/shared';
import type { ChatMessageRow, NotificationRow, PushDeviceRow } from '@dogpark/index';
import type { Deps, PushService } from '../context.ts';
import { chatMessage, notificationMessage, personName } from './payload.ts';
import { createWebPushTransport, type DeliveryResult, type PushMessage, type PushTransport } from './transports.ts';

export interface PushTransports {
  web?: PushTransport;
}

export interface PushOptions {
  /** Replaces the transports built from config. A missing one means that channel is off. */
  transports?: PushTransports;
  /** A burst of chat messages inside this window becomes one follow-up push. */
  collapseMs?: number;
  /** Waits between retries. Injected so tests need not wait. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_COLLAPSE_MS = 15_000;
const RETRY_DELAYS_MS = [1_000, 5_000];
const MAX_RETRY_WAIT_MS = 30_000;

/** The transports Config enables. Web Push is off when its keys are empty. */
export function transportsFromConfig(config: Deps['config']): PushTransports {
  const p = config.push;
  const out: PushTransports = {};
  if (p.vapidPublicKey && p.vapidPrivateKey) {
    out.web = createWebPushTransport({ publicKey: p.vapidPublicKey, privateKey: p.vapidPrivateKey, subject: p.vapidSubject });
  }
  return out;
}

/** Which transport a device's token goes through, or undefined when that channel is off. */
export function transportFor(transports: PushTransports, device: Pick<PushDeviceRow, 'platform' | 'token'>): PushTransport | undefined {
  if (device.platform === 'web') return transports.web;
  return undefined;
}

interface Burst {
  timer: ReturnType<typeof setTimeout>;
  count: number;
  senders: string[];
}

export function createPushService(deps: Deps, options: PushOptions = {}): PushService {
  const { index, log, now, communities } = deps;
  const transports = options.transports ?? transportsFromConfig(deps.config);
  const collapseMs = options.collapseMs ?? DEFAULT_COLLAPSE_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const bursts = new Map<string, Burst>();
  let unsubscribe: (() => void)[] = [];
  let running = false;

  async function sendWithRetry(transport: PushTransport, device: PushDeviceRow, message: PushMessage): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let result: DeliveryResult;
      try {
        result = await transport.send(device.token, message);
      } catch (error) {
        result = { ok: false, gone: false, retryable: true, reason: String(error) };
      }
      if (result.ok) return;
      if (result.gone) {
        log.info('push: removing a device its push service no longer knows', { platform: device.platform, reason: result.reason });
        await index.deletePushDevice(device.id).catch((e: unknown) => log.warn('push: could not remove device', { error: String(e) }));
        return;
      }
      if (!result.retryable || attempt >= RETRY_DELAYS_MS.length || !running) {
        log.warn('push: delivery failed', { platform: device.platform, reason: result.reason, attempts: attempt + 1 });
        return;
      }
      await sleep(Math.min(MAX_RETRY_WAIT_MS, Math.max(result.retryAfterMs ?? 0, RETRY_DELAYS_MS[attempt]!)));
    }
  }

  /**
   * Which of a person's devices hear about something, and as which community. About a group: their
   * devices in the group's own community's app; with none there, in the one app they added the group
   * to that they used last. Anything else (a chat): the app they used last. One community, so one
   * thing never reaches a person twice through two apps.
   */
  function route(did: string, groupDid: string | null): { devices: PushDeviceRow[]; communityId: string } {
    const all = index.listPushDevices(did);
    const newest = (devices: PushDeviceRow[]) => devices.reduce<PushDeviceRow | null>((a, d) => (!a || d.lastSeenAt > a.lastSeenAt ? d : a), null);
    const inCommunity = (id: string) => ({ devices: all.filter((d) => d.communityId === id), communityId: id });
    if (groupDid) {
      const own = communities.communityOf(groupDid)?.id;
      if (own && all.some((d) => d.communityId === own)) return inCommunity(own);
      const added = new Set(communities.addedIn(groupDid, did));
      const last = newest(all.filter((d) => added.has(d.communityId)));
      return last ? inCommunity(last.communityId) : { devices: [], communityId: '' };
    }
    const last = newest(all);
    return last ? inCommunity(last.communityId) : { devices: [], communityId: '' };
  }

  /** The community a push names, as the device's app shows it. */
  function from(communityId: string): PushMessage['community'] {
    const community = communityId ? communities.byId(communityId) : null;
    return community ? { name: community.name, icon: RAW_PATHS.communityIcon(community.brand.iconVersion) } : undefined;
  }

  async function deliver(did: string, groupDid: string | null, message: PushMessage): Promise<void> {
    const { devices, communityId } = route(did, groupDid);
    const community = from(communityId);
    if (community) message = { ...message, community };
    await Promise.all(
      devices.map(async (device) => {
        const transport = transportFor(transports, device);
        if (transport) await sendWithRetry(transport, device, message);
      }),
    );
  }

  /** Runs work from a listener: never throws, never blocks the index. */
  const detach = (what: string, work: () => Promise<void>) => {
    void work().catch((error: unknown) => log.error(`push: ${what} failed`, { error: String(error) }));
  };

  function onNotification(row: NotificationRow): void {
    detach('notification', async () => {
      const message = await notificationMessage(index, row);
      if (message) await deliver(row.recipientDid, row.groupDid || null, message);
    });
  }

  /**
   * A member's chat setting, or null when nothing should be pushed to them: they muted the chat
   * for good (`chat_member.muted`), for a while (`mutedUntil`), or turned its pushes off.
   */
  function chatPushSettings(chatId: string, did: string): ChatNotifySettings | null {
    const member = index.getChatMember(chatId, did);
    if (!member) return null;
    const settings = readNotifySettings('chat', index.getNotifySetting(did, 'chat', chatId)?.settings);
    return chatMutedAt(member.muted, settings, now()) || !settings.push ? null : settings;
  }

  function onChatMessage(row: ChatMessageRow): void {
    if (row.deleted) return;
    detach('chat message', async () => {
      const sender = personName(index, row.senderDid);
      for (const member of index.listChatMembers(row.chatId)) {
        if (member.memberDid === row.senderDid) continue;
        const settings = chatPushSettings(row.chatId, member.memberDid);
        if (!settings) continue;
        const key = `${row.chatId}#${member.memberDid}`;
        const burst = bursts.get(key);
        if (burst) {
          // Inside a burst: count it, and say it in one push when the window closes.
          burst.count++;
          if (!burst.senders.includes(sender)) burst.senders.push(sender);
          continue;
        }
        openWindow(key, row.chatId, member.memberDid);
        await deliver(member.memberDid, null, chatMessage(row.chatId, settings.showSender ? [sender] : [], 1));
      }
    });
  }

  function openWindow(key: string, chatId: string, recipient: string): void {
    const burst: Burst = {
      count: 0,
      senders: [],
      timer: setTimeout(() => {
        bursts.delete(key);
        if (burst.count === 0 || !running) return;
        // The settings as they are now: someone who muted the chat during the burst hears nothing more.
        const settings = chatPushSettings(chatId, recipient);
        if (!settings) return;
        openWindow(key, chatId, recipient);
        detach('chat burst', () => deliver(recipient, null, chatMessage(chatId, settings.showSender ? burst.senders : [], burst.count)));
      }, collapseMs),
    };
    (burst.timer as { unref?: () => void }).unref?.();
    bursts.set(key, burst);
  }

  return {
    start() {
      if (running) return;
      running = true;
      unsubscribe = [index.onNotification(onNotification), index.onChatMessage(onChatMessage)];
      const on = Object.entries(transports).filter(([, t]) => t).map(([name]) => name);
      log.info('push: started', { channels: on.length ? on.join(', ') : 'none' });
    },
    stop() {
      running = false;
      for (const off of unsubscribe) off();
      unsubscribe = [];
      for (const burst of bursts.values()) clearTimeout(burst.timer);
      bursts.clear();
      for (const transport of Object.values(transports)) transport?.close?.();
    },
    async forgetDevicesOf(did) {
      // A burst waiting to be summed up for them would find no device anyway; drop it now.
      for (const [key, burst] of bursts) {
        if (key.endsWith(`#${did}`)) {
          clearTimeout(burst.timer);
          bursts.delete(key);
        }
      }
      const devices = index.listPushDevices(did);
      for (const device of devices) await index.deletePushDevice(device.id);
      if (devices.length) log.info('push: forgot every device of a member who signed out everywhere', { devices: devices.length });
      return devices.length;
    },
  };
}
