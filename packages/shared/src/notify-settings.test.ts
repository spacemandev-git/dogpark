/** Tests for notification settings: parsing, storage form, defaults, and which setting decides a notification. */

import { describe, expect, test } from 'bun:test';
import {
  CHAT_NOTIFY_DEFAULTS,
  chatMutedAt,
  EVENT_NOTIFY_DEFAULTS,
  GROUP_NOTIFY_DEFAULTS,
  notifyLevelFor,
  parseNotifySettings,
  readNotifySettings,
} from './notify-settings.ts';

describe('parseNotifySettings', () => {
  test('fills missing keys with the defaults and drops unknown ones', () => {
    expect(parseNotifySettings('group', { posts: 'push', colour: 'red' })).toEqual({ ...GROUP_NOTIFY_DEFAULTS, posts: 'push' });
    expect(parseNotifySettings('chat', {})).toEqual(CHAT_NOTIFY_DEFAULTS);
    expect(parseNotifySettings('event', { remindBefore: 1440 })).toEqual({ ...EVENT_NOTIFY_DEFAULTS, remindBefore: 1440 });
  });

  test('a known key with a value it cannot take makes the whole thing invalid', () => {
    expect(parseNotifySettings('chat', { push: 'yes' })).toBeNull();
    expect(parseNotifySettings('chat', { mutedUntil: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseNotifySettings('event', { updates: true })).toBeNull();
    expect(parseNotifySettings('group', ['push'])).toBeNull();
  });
});

// How settings are stored, and that defaults store nothing, is proved through the route in
// packages/api/src/routes/notify-settings.test.ts.
describe('stored form', () => {
  test('unreadable JSON reads as the defaults', () => {
    expect(readNotifySettings('group', undefined)).toEqual(GROUP_NOTIFY_DEFAULTS);
    expect(readNotifySettings('group', '{not json')).toEqual(GROUP_NOTIFY_DEFAULTS);
    expect(readNotifySettings('group', '{"posts":"loud"}')).toEqual(GROUP_NOTIFY_DEFAULTS);
  });
});

describe('which setting decides a notification', () => {
  const n = (kind: string) => ({ kind, groupDid: 'did:plc:g', subjectUri: 'at://e' });

  test('levels from the recipient\'s settings, defaults when none', () => {
    const stored = new Map([
      ['group#did:plc:g', '{"comments":"off","posts":"app"}'],
      ['event#at://e', '{"rsvps":"push"}'],
    ]);
    const lookup = (scope: string, target: string) => stored.get(`${scope}#${target}`);
    expect(notifyLevelFor(n('comment'), lookup)).toBe('off');
    expect(notifyLevelFor(n('post'), lookup)).toBe('app');
    expect(notifyLevelFor(n('mention'), lookup)).toBe('push');
    expect(notifyLevelFor(n('eventRsvp'), lookup)).toBe('push');
    expect(notifyLevelFor(n('eventRsvp'), () => undefined)).toBe('app');
    expect(notifyLevelFor(n('post'), () => undefined)).toBe('off');
    expect(notifyLevelFor(n('invite'), () => '{"posts":"off"}')).toBe('push');
    // No group to look a setting up by: nothing to turn it off.
    expect(notifyLevelFor({ kind: 'comment', groupDid: '', subjectUri: '' }, () => '{"comments":"off"}')).toBe('push');
  });

  test('chatMutedAt', () => {
    expect(chatMutedAt(true, CHAT_NOTIFY_DEFAULTS, 100)).toBe(true);
    expect(chatMutedAt(false, { ...CHAT_NOTIFY_DEFAULTS, mutedUntil: 101 }, 100)).toBe(true);
    expect(chatMutedAt(false, { ...CHAT_NOTIFY_DEFAULTS, mutedUntil: 100 }, 100)).toBe(false);
  });
});
