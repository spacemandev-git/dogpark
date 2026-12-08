/** Tests for notification settings: parsing, storage form, defaults, and which setting decides a notification. */

import { describe, expect, test } from 'bun:test';
import {
  CHAT_NOTIFY_DEFAULTS,
  chatMutedAt,
  EVENT_NOTIFY_DEFAULTS,
  GROUP_NOTIFY_DEFAULTS,
  isDefaultNotifySettings,
  notifyLevelFor,
  notifyRuleFor,
  notifySettingId,
  notifySettingsJson,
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
    expect(parseNotifySettings('group', { posts: 'loud' })).toBeNull();
    expect(parseNotifySettings('chat', { push: 'yes' })).toBeNull();
    expect(parseNotifySettings('chat', { mutedUntil: -5 })).toBeNull();
    expect(parseNotifySettings('chat', { mutedUntil: Number.POSITIVE_INFINITY })).toBeNull();
    expect(parseNotifySettings('event', { remindBefore: 30 })).toBeNull();
    expect(parseNotifySettings('event', { updates: true })).toBeNull();
    expect(parseNotifySettings('group', null)).toBeNull();
    expect(parseNotifySettings('group', ['push'])).toBeNull();
  });
});

describe('stored form', () => {
  test('JSON has the known keys in the defaults\' order and reads back the same', () => {
    const settings = parseNotifySettings('chat', { showSender: false, mutedUntil: 5, push: true })!;
    const json = notifySettingsJson('chat', settings);
    expect(json).toBe('{"push":true,"mutedUntil":5,"showSender":false}');
    expect(readNotifySettings('chat', json)).toEqual(settings);
  });

  test('unreadable JSON reads as the defaults', () => {
    expect(readNotifySettings('group', undefined)).toEqual(GROUP_NOTIFY_DEFAULTS);
    expect(readNotifySettings('group', '{not json')).toEqual(GROUP_NOTIFY_DEFAULTS);
    expect(readNotifySettings('group', '{"posts":"loud"}')).toEqual(GROUP_NOTIFY_DEFAULTS);
  });

  test('isDefaultNotifySettings', () => {
    expect(isDefaultNotifySettings('event', { ...EVENT_NOTIFY_DEFAULTS })).toBe(true);
    expect(isDefaultNotifySettings('event', { ...EVENT_NOTIFY_DEFAULTS, remindBefore: 0 })).toBe(false);
  });

  test('notifySettingId', () => {
    expect(notifySettingId('did:plc:a', 'event', 'at://x')).toBe('did:plc:a#event#at://x');
  });
});

describe('which setting decides a notification', () => {
  const n = (kind: string) => ({ kind, groupDid: 'did:plc:g', subjectUri: 'at://e' });

  test('rules by kind', () => {
    expect(notifyRuleFor(n('post'))).toEqual({ scope: 'group', target: 'did:plc:g', key: 'posts' });
    expect(notifyRuleFor(n('reply'))).toEqual({ scope: 'group', target: 'did:plc:g', key: 'comments' });
    expect(notifyRuleFor(n('eventCancelled'))).toEqual({ scope: 'event', target: 'at://e', key: 'updates' });
    expect(notifyRuleFor(n('eventRsvp'))).toEqual({ scope: 'event', target: 'at://e', key: 'rsvps' });
    for (const kind of ['invite', 'joinApproved', 'roleChanged', 'chatAdded', 'eventReminder']) expect(notifyRuleFor(n(kind))).toBeNull();
  });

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
