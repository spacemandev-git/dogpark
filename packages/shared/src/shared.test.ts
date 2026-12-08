import { describe, expect, test } from 'bun:test';
import {
  LIMITS,
  NSID,
  buildFacets,
  areaFromRecord,
  areaRecord,
  checkArea,
  distanceMeters,
  fillPath,
  foldLatin,
  formatCount,
  formatDistance,
  groupAddressFromName,
  isDid,
  isHandle,
  isRoleId,
  mentionedDids,
  mergePowerPermissions,
  normalizeArea,
  normalizePersonLocation,
  parseAreaColumn,
  parseLocationColumn,
  toMeters,
  parseRecordUri,
  parseSpaceUri,
  parseStdbSubject,
  permissionsToPowers,
  planEncryptedUpload,
  planUpload,
  powersToPermissions,
  recordUri,
  roleIdFromName,
  sanitizeFacets,
  segmentRichText,
  spaceUri,
  splitRouteKey,
  stdbSubject,
  tid,
  utf8Length,
} from './index.ts';
import { DARK, LIGHT } from './theme.ts';

describe('ids', () => {
  const group = 'did:plc:abcdefghijklmnopqrstuvwx';
  const author = 'did:plc:zyxwvutsrqponmlkjihgfedc';

  test('a database token subject is the DID, then the last sign-out everywhere if there was one', () => {
    expect(stdbSubject(group, 0)).toBe(group);
    expect(stdbSubject(group, 1796635145707)).toBe(`${group}#1796635145707`);
    expect(parseStdbSubject(group)).toEqual({ did: group, signedOutAt: 0 });
    expect(parseStdbSubject(`${group}#1796635145707`)).toEqual({ did: group, signedOutAt: 1796635145707 });
    expect(parseStdbSubject('did:web:example.com:people:carol#5')).toEqual({ did: 'did:web:example.com:people:carol', signedOutAt: 5 });
    // One spelling for each: anything else would be a second identity for the same person.
    for (const bad of [`${group}#`, `${group}#0`, `${group}#012`, `${group}#1.5`, `${group}#1#2`, `${group}#-1`, `${group}#12345678901234567`, 'service:dogpark-api', '#5', '', 5, null]) {
      expect(parseStdbSubject(bad)).toBeNull();
    }
  });

  test('recognizes DIDs and handles', () => {
    expect(isDid(group)).toBe(true);
    expect(isDid('did:web:groups.dogpark.space')).toBe(true);
    expect(isDid('plc:abc')).toBe(false);
    expect(isDid("did:plc:abc' OR 1=1")).toBe(false);
    expect(isHandle('alice.dogpark.space')).toBe(true);
    expect(isHandle('alice')).toBe(false);
  });

  test('space URIs round-trip', () => {
    const space = { authority: group, type: NSID.boardSpace, skey: 'self' };
    expect(spaceUri(space)).toBe(`at:space/${group}/space.dogpark.board/self`);
    expect(parseSpaceUri(spaceUri(space))).toEqual(space);
    const record = { ...space, repo: author, collection: NSID.post, rkey: tid() };
    expect(parseRecordUri(recordUri(record))).toEqual(record);
    expect(parseRecordUri(spaceUri(space))).toBeNull();
  });

  test('rejects malformed space URIs', () => {
    expect(parseSpaceUri(`at://${group}/space.dogpark.board/self`)).toBeNull();
    expect(parseSpaceUri(`at:space/${group}/space.dogpark.board`)).toBeNull();
    expect(parseSpaceUri(`at:space/not-a-did/space.dogpark.board/self`)).toBeNull();
    expect(parseSpaceUri(`at:space/${group}/space.dogpark.board/self/${author}/space.dogpark.post`)).toBeNull();
  });

  test('TIDs are 13 characters and sort by creation', () => {
    const a = tid(1_700_000_000_000);
    const b = tid(1_700_000_000_001);
    const c = tid(1_700_000_000_001);
    expect(a).toHaveLength(13);
    expect(a < b).toBe(true);
    expect(b < c).toBe(true);
  });

  test('role IDs and group addresses derive from names', () => {
    expect(roleIdFromName('Park Ranger 2')).toBe('park-ranger');
    expect(roleIdFromName('!!')).toBeNull();
    expect(isRoleId('dogpark-app')).toBe(true);
    expect(isRoleId('ab')).toBe(false);
    expect(isRoleId('Admin')).toBe(false);
    expect(groupAddressFromName('Mission Dolores Dog Park!')).toBe('mission-dolores-dog-park');
  });

  test('accented names fold to the same ID whether or not the runtime can normalize text', () => {
    const cases: [string, string][] = [
      ['Café Dogs', 'cafe-dogs'],
      ['Señor Ñandú', 'senor-nandu'],
      ['Straße & Œuvre', 'strasse-oeuvre'],
      ['Łódź Pugs', 'lodz-pugs'],
      // A letter typed as "e" followed by a combining accent.
      ['Cafe\u0301 Dogs', 'cafe-dogs'],
    ];
    for (const [name, address] of cases) expect(groupAddressFromName(name)).toBe(address);
    expect(roleIdFromName('Crème de la Crème')).toBe('creme-de-la-creme');
    expect(foldLatin('ÅNGSTRÖM')).toBe('angstrom');
    // NativeScript's engine: `normalize` hands its input back unchanged.
    const real = String.prototype.normalize;
    String.prototype.normalize = function () {
      return String(this);
    };
    try {
      for (const [name, address] of cases) expect(groupAddressFromName(name)).toBe(address);
    } finally {
      String.prototype.normalize = real;
    }
  });

  test('text and control colours keep WCAG AA contrast on every surface, light and dark', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    for (const p of [LIGHT, DARK]) {
      for (const surface of [p.bg, p.surface, p.surfaceAlt]) {
        for (const text of [p.ink, p.inkSoft, p.inkFaint, p.primaryStrong]) expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.controlLine, surface)).toBeGreaterThanOrEqual(3);
      }
      for (const text of [p.danger, p.success, p.warning]) expect(contrast(text, p.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.danger, p.dangerSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.success, p.successSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.warning, p.warningSoft)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.onPrimary, p.primaryStrong)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('counts are written with thousands separators', () => {
    expect(formatCount(999)).toBe('999');
    expect(formatCount(10000)).toBe('10,000');
    expect(formatCount(1234567)).toBe('1,234,567');
  });
});

describe('area', () => {
  const center = { latitude: 45.5152, longitude: -122.6784 };
  const area = normalizeArea({ center, radiusMeters: toMeters(5, 'mi'), unit: 'mi' });

  test('measures distance on the globe', () => {
    // Portland to Seattle is about 233 km.
    const d = distanceMeters(center, { latitude: 47.6062, longitude: -122.3321 });
    expect(d).toBeGreaterThan(230_000);
    expect(d).toBeLessThan(236_000);
    expect(distanceMeters(center, center)).toBe(0);
  });

  test('admits people inside the radius and refuses those outside or without a location', () => {
    expect(checkArea(area, { latitude: 45.52, longitude: -122.68 })).toEqual({ allowed: true });
    expect(checkArea(area, { latitude: 45.7, longitude: -122.68 })).toEqual({ allowed: false, reason: 'outsideArea' });
    expect(checkArea(area, null)).toEqual({ allowed: false, reason: 'noLocation' });
    expect(checkArea(area, null, true)).toEqual({ allowed: true });
    expect(checkArea(null, null)).toEqual({ allowed: true });
  });

  test('validates an area and keeps its unit', () => {
    expect(area).toEqual({ center, radiusMeters: 8047, unit: 'mi' });
    expect(formatDistance(area.radiusMeters, 'mi')).toBe('5 mi');
    expect(formatDistance(2500, 'km')).toBe('2.5 km');
    expect(() => normalizeArea({ center, radiusMeters: 10, unit: 'km' })).toThrow();
    expect(() => normalizeArea({ center, radiusMeters: 5000, unit: 'furlong' })).toThrow();
    expect(() => normalizeArea({ center: { latitude: 91, longitude: 0 }, radiusMeters: 5000, unit: 'km' })).toThrow();
    expect(() => normalizeArea(null)).toThrow();
  });

  test('round-trips through a record, whose coordinates are strings', () => {
    const record = areaRecord(area);
    expect(record.latitude).toBe('45.5152');
    expect(areaFromRecord(record)).toEqual(area);
    expect(areaFromRecord({ latitude: 'north', longitude: '1', radiusMeters: 5000, unit: 'km' })).toBeNull();
    expect(areaFromRecord('nope')).toBeNull();
  });

  test('keeps a person\'s location to about 100 metres', () => {
    expect(normalizePersonLocation({ latitude: 45.515234, longitude: -122.678449 })).toEqual({ latitude: 45.515, longitude: -122.678 });
    expect(normalizePersonLocation({ latitude: Number.NaN, longitude: 0 })).toBeNull();
    expect(normalizePersonLocation({ latitude: 0, longitude: 181 })).toBeNull();
  });

  test('parses the columns leniently', () => {
    expect(parseAreaColumn(JSON.stringify(area))).toEqual(area);
    expect(parseAreaColumn('')).toBeNull();
    expect(parseAreaColumn('{oops')).toBeNull();
    expect(parseLocationColumn('{"latitude":45.5,"longitude":-122.6,"at":7}')).toEqual({ latitude: 45.5, longitude: -122.6, at: 7 });
    expect(parseLocationColumn('')).toBeNull();
  });
});

describe('richtext', () => {
  const alice = 'did:plc:alicealicealicealicealice';

  test('builds mention and link facets with UTF-8 byte offsets', () => {
    const text = '🐕 hi @alice.dogpark.space see https://example.com/a?b=1.';
    const facets = buildFacets(text, [{ handle: 'alice.dogpark.space', did: alice }]);
    expect(facets).toHaveLength(2);
    expect(mentionedDids(facets)).toEqual([alice]);
    const segments = segmentRichText(text, facets);
    expect(segments.map((s) => s.text).join('')).toBe(text);
    expect(segments.find((s) => s.mention)?.text).toBe('@alice.dogpark.space');
    expect(segments.find((s) => s.link)?.link?.uri).toBe('https://example.com/a?b=1');
    // The emoji is 4 bytes, so the mention starts at byte 8, not UTF-16 index 6.
    expect(facets[0]!.index.byteStart).toBe(8);
  });

  test('leaves unresolved mentions and email addresses as plain text', () => {
    expect(buildFacets('hello @nobody.example.com')).toEqual([]);
    expect(buildFacets('mail bob@alice.dogpark.space', [{ handle: 'alice.dogpark.space', did: alice }])).toEqual([]);
  });

  test('sanitizes facets from other clients', () => {
    const text = 'hello world';
    const facets = sanitizeFacets(text, [
      { index: { byteStart: 0, byteEnd: 5 }, features: [{ $type: NSID.mention, did: alice }] },
      { index: { byteStart: 3, byteEnd: 8 }, features: [{ $type: NSID.link, uri: 'https://ok.example' }] },
      { index: { byteStart: 6, byteEnd: 99 }, features: [{ $type: NSID.link, uri: 'https://ok.example' }] },
      { index: { byteStart: 6, byteEnd: 11 }, features: [{ $type: NSID.link, uri: 'javascript:alert(1)' }] },
      { index: { byteStart: 6, byteEnd: 11 }, features: [{ $type: 'app.other#thing' }] },
      'nonsense',
    ]);
    expect(facets).toHaveLength(1);
    expect(facets[0]!.features[0]).toEqual({ $type: NSID.mention, did: alice });
    expect(sanitizeFacets(text, 'nope')).toEqual([]);
  });

  test('utf8Length counts bytes', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
    expect(utf8Length('🐕')).toBe(4);
  });
});

describe('powers', () => {
  test('powers map to permissions and back', () => {
    const permissions = powersToPermissions(['moderate', 'manageEvents']);
    expect(permissionsToPowers(permissions)).toEqual(['moderate', 'manageEvents']);
    expect(permissionsToPowers([])).toEqual([]);
  });

  test('the founder admin role holds every power', () => {
    const admin = [
      'include:org.atgrp.authManageAdmin',
      'space:*?collection=com.atproto.label.record',
      'space:*?manage=update',
      'space:*?manage=create&manage=delete',
      'space:*?collection=*',
      'repo:*',
    ];
    expect(permissionsToPowers(admin)).toHaveLength(5);
  });

  test('editing powers keeps permissions another app gave the role', () => {
    const merged = mergePowerPermissions(['rpc:app.other.thing?aud=*', ...powersToPermissions(['moderate'])], [
      'manageEvents',
    ]);
    expect(merged).toContain('rpc:app.other.thing?aud=*');
    expect(permissionsToPowers(merged)).toEqual(['manageEvents']);
  });
});

describe('media', () => {
  const MB = 1024 * 1024;

  test('stores small files, compresses big media, refuses big documents', () => {
    expect(planUpload('image/jpeg', 2 * MB)).toEqual({ action: 'store' });
    expect(planUpload('video/mp4', LIMITS.attachmentMaxBytes)).toEqual({ action: 'store' });
    expect(planUpload('video/mp4', LIMITS.attachmentMaxBytes + 1)).toEqual({ action: 'compress' });
    expect(planUpload('application/pdf', 30 * MB).action).toBe('reject');
    expect(planUpload('application/x-msdownload', 1 * MB).action).toBe('reject');
    expect(planUpload('video/mp4', LIMITS.uploadHardMaxBytes + 1).action).toBe('reject');
  });

  test('encrypted chats shrink images on the device and refuse oversized video', () => {
    expect(planEncryptedUpload('image/png', 30 * MB)).toEqual({ action: 'compress' });
    expect(planEncryptedUpload('image/png', 2 * MB)).toEqual({ action: 'store' });
    // A camera's photo is re-encoded at any size: its location comes out, and HEIC becomes JPEG.
    expect(planEncryptedUpload('image/jpeg', 2 * MB)).toEqual({ action: 'compress' });
    expect(planEncryptedUpload('image/heic', 2 * MB)).toEqual({ action: 'compress' });
    expect(planEncryptedUpload('IMAGE/HEIF', 2 * MB)).toEqual({ action: 'compress' });
    expect(planEncryptedUpload('image/gif', 2 * MB)).toEqual({ action: 'store' });
    expect(planEncryptedUpload('video/mp4', 30 * MB).action).toBe('reject');
    expect(planEncryptedUpload('video/mp4', 10 * MB)).toEqual({ action: 'store' });
  });
});

describe('api helpers', () => {
  test('splits route keys and fills path parameters', () => {
    expect(splitRouteKey('GET /api/groups/:did')).toEqual({ method: 'GET', path: '/api/groups/:did' });
    expect(fillPath('/api/groups/:did/join', { did: 'did:plc:abc' })).toBe('/api/groups/did%3Aplc%3Aabc/join');
    expect(() => fillPath('/api/groups/:did')).toThrow();
  });
});
