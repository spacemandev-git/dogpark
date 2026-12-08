/**
 * Delivers a push for each notification and chat message the index reports, to every device the
 * recipient registered. Failures are retried a few times and then dropped; a device whose push
 * service says its token is gone is forgotten. Nothing here may throw into the index's listener.
 */

import { chatMutedAt, readNotifySettings, type ChatNotifySettings } from '@dogpark/shared';
import type { ChatMessageRow, NotificationRow, PushDeviceRow } from '@dogpark/stdb';
import type { Deps, PushService } from '../context.ts';
import { chatMessage, notificationMessage, personName } from './payload.ts';
import {
  APNS_TOKEN,
  createApnsTransport,
  createFcmTransport,
  createWebPushTransport,
  type DeliveryResult,
  type PushMessage,
  type PushTransport,
} from './transports.ts';

export interface PushTransports {
  web?: PushTransport;
  fcm?: PushTransport;
  apns?: PushTransport;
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

/** The transports Config enables. Each channel is off when its settings are empty. */
export function transportsFromConfig(config: Deps['config'], log: Deps['log']): PushTransports {
  const p = config.push;
  const out: PushTransports = {};
  if (p.vapidPublicKey && p.vapidPrivateKey) {
    out.web = createWebPushTransport({ publicKey: p.vapidPublicKey, privateKey: p.vapidPrivateKey, subject: p.vapidSubject });
  }
  if (p.fcmServiceAccount) {
    try {
      out.fcm = createFcmTransport(p.fcmServiceAccount);
    } catch (error) {
      log.error('push: FCM is configured but unusable; Android pushes are off', { error: (error as Error).message });
    }
  }
  if (p.apnsKey && p.apnsKeyId && p.apnsTeamId && p.apnsBundleId) {
    out.apns = createApnsTransport({ key: p.apnsKey, keyId: p.apnsKeyId, teamId: p.apnsTeamId, bundleId: p.apnsBundleId, production: p.apnsProduction });
  }
  return out;
}

/** Which transport a device's token goes through, or undefined when that channel is off. */
export function transportFor(transports: PushTransports, device: Pick<PushDeviceRow, 'platform' | 'token'>): PushTransport | undefined {
  if (device.platform === 'web') return transports.web;
  if (device.platform === 'android') return transports.fcm;
  if (device.platform === 'ios') {
    // An iOS app registers either its raw APNs token (hex) or an FCM token that FCM relays to APNs.
    return APNS_TOKEN.test(device.token) ? transports.apns : transports.fcm;
  }
  return undefined;
}

interface Burst {
  timer: ReturnType<typeof setTimeout>;
  count: number;
  senders: string[];
}

export function createPushService(deps: Deps, options: PushOptions = {}): PushService {
  const { index, log, now } = deps;
  const transports = options.transports ?? transportsFromConfig(deps.config, log);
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

  async function deliver(did: string, message: PushMessage): Promise<void> {
    const devices = index.listPushDevices(did);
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
      if (message) await deliver(row.recipientDid, message);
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
        await deliver(member.memberDid, chatMessage(row.chatId, settings.showSender ? [sender] : [], 1));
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
        detach('chat burst', () => deliver(recipient, chatMessage(chatId, settings.showSender ? burst.senders : [], burst.count)));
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
  };
}
