/**
 * My notification settings for each group, chat and event, read live from `my_notify_settings`
 * and written through the API. A group, chat or event with no row has the defaults. A chat muted
 * "until I turn it back on" is the chat member's own `muted` flag (`ChatEngine.setMuted`); a
 * timed mute is `mutedUntil` here, and `muteChat` keeps the two in step.
 */

import { derived, type Readable } from 'svelte/store';
import {
  readNotifySettings,
  type ChatNotifySettings,
  type EventNotifySettings,
  type GroupNotifySettings,
  type NotifyScope,
  type NotifySettingsByScope,
} from '@dogpark/shared';
import type { NotifySettingRow } from '@dogpark/index';
import { peek, type Loadable, type RealtimeHub } from './live.ts';
import type { Session } from './session.ts';

/** How long to mute a chat: a number of milliseconds from now, `forever`, or null to unmute. */
export type ChatMute = number | 'forever' | null;

export class NotifySettings {
  /** Every setting I have changed from the defaults, by `notifySettingId` minus my DID: `<scope>#<target>`. */
  readonly rows: Readable<Loadable<Map<string, NotifySettingRow>>>;

  constructor(
    hub: RealtimeHub,
    private readonly session: Session,
    private readonly setChatMuted: (chatId: string, muted: boolean) => Promise<void>,
  ) {
    this.rows = derived(hub.view('my_notify_settings', []), (s) => ({
      ...s,
      data: new Map(s.data.map((r) => [`${r.scope}#${r.target}`, r])),
    }));
  }

  /** A scope's settings for one group, chat or event, with the defaults filled in. */
  of<S extends NotifyScope>(scope: S, target: string): Readable<NotifySettingsByScope[S]> {
    return derived(this.rows, (s) => readNotifySettings(scope, s.data.get(`${scope}#${target}`)?.settings));
  }

  group(groupDid: string): Readable<GroupNotifySettings> {
    return this.of('group', groupDid);
  }

  chat(chatId: string): Readable<ChatNotifySettings> {
    return this.of('chat', chatId);
  }

  event(eventUri: string): Readable<EventNotifySettings> {
    return this.of('event', eventUri);
  }

  /** Changes some of a group's, chat's or event's settings; the rest stay as they are. */
  async set<S extends NotifyScope>(scope: S, target: string, change: Partial<NotifySettingsByScope[S]>): Promise<void> {
    const current = readNotifySettings(scope, peek(this.rows).data.get(`${scope}#${target}`)?.settings);
    await this.session.api.call('PUT /api/notify-settings', {
      body: { scope, target, settings: { ...current, ...change } as Record<string, unknown> },
    });
  }

  /** Mutes a chat for a while, for good, or (null) not at all. */
  async muteChat(chatId: string, mute: ChatMute, now = Date.now()): Promise<void> {
    await this.setChatMuted(chatId, mute === 'forever');
    await this.set('chat', chatId, { mutedUntil: typeof mute === 'number' ? now + mute : 0 });
  }
}
