/** Records from spaces are untrusted: malformed ones come back null, never throw. */

import { describe, expect, test } from 'bun:test';
import { createMemoryIndex } from '../testing/memory-index.ts';
import { createFakeMedia } from '../testing/fake-media.ts';
import { channelInfoOf, contentOf, eventOf, flairOf, recordTime, settingsOf } from './records.ts';

const index = createMemoryIndex();
const media = createFakeMedia(index, 'http://localhost:8787');
const deps = { index, media };
const now = Date.parse('2026-12-01T00:00:00Z');

describe('sync records', () => {
  test('content', () => {
    expect(contentOf(deps, { text: 'hi' }, 100, 'did:plc:a', 'did:plc:g')?.text).toBe('hi');
    expect(contentOf(deps, { text: 42 }, 100, 'did:plc:a', 'did:plc:g')).toBeNull();
    expect(contentOf(deps, { text: '   ' }, 100, 'did:plc:a', 'did:plc:g')).toBeNull();
    expect(contentOf(deps, { text: 'x'.repeat(101) }, 100, 'did:plc:a', 'did:plc:g')).toBeNull();
    // A reference to media that is not this author's upload in this group is dropped.
    expect(contentOf(deps, { text: 'pic', media: [{ id: 'nope', kind: 'image', mime: 'image/png', size: 1 }] }, 100, 'did:plc:a', 'did:plc:g')?.media).toBe('[]');
  });

  test('times', () => {
    expect(recordTime('yesterday', now)).toBeNull();
    expect(recordTime('2030-01-01T00:00:00Z', now)).toBe(now + 5 * 60_000);
  });

  test('events', () => {
    const ok = eventOf(deps, { name: 'Romp', startsAt: '2026-12-02T10:00:00Z', timezone: 'America/Los_Angeles', location: { name: 'Hill', latitude: '37.7', longitude: '-122.4' }, showAttendees: true, shareable: false }, 'did:plc:g', now);
    expect(ok?.location).toBe(JSON.stringify({ name: 'Hill', latitude: 37.7, longitude: -122.4 }));
    expect(eventOf(deps, { name: 'Romp', startsAt: '2026-12-02T10:00:00Z', timezone: 'Mars/Olympus' }, 'did:plc:g', now)).toBeNull();
    expect(eventOf(deps, { name: 'Romp', startsAt: '2026-12-02T10:00:00Z', endsAt: '2026-12-01T10:00:00Z', timezone: 'UTC' }, 'did:plc:g', now)).toBeNull();
  });

  test('settings, flair and channel info', () => {
    const area = { latitude: '37.76', longitude: '-122.42', radiusMeters: 5000, unit: 'km' };
    expect(settingsOf(deps, { visibility: 'public', listed: true, area }, 'did:plc:g')?.area).toEqual({ center: { latitude: 37.76, longitude: -122.42 }, radiusMeters: 5000, unit: 'km' });
    expect(settingsOf(deps, { visibility: 'public', listed: true, area: { ...area, radiusMeters: 1 } }, 'did:plc:g')?.area).toBeNull();
    // A record from before areas, with the old ZIP rule, has no area.
    expect(settingsOf(deps, { visibility: 'public', listed: true, zipRule: { mode: 'allow', zips: ['94110'] } }, 'did:plc:g')?.area).toBeNull();
    expect(settingsOf(deps, 'nope', 'did:plc:g')).toBeNull();
    expect(flairOf({ color: 'mint', emoji: '🐕' })).toEqual({ color: 'mint', emoji: '🐕' });
    expect(flairOf({ color: 'neon' })).toBeNull();
    expect(channelInfoOf({ name: '' }, now)).toBeNull();
  });
});
