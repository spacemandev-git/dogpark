/**
 * Each host installs as its own app: the manifest names the host's community (or the platform),
 * and the icons are drawn per community, at the sizes the manifest promises, and change when the
 * community's look changes.
 */

import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import { contrastRatio } from '@dogpark/shared/theme';
import { buildManifest, shortName } from './manifest.ts';
import { iconCacheControl, iconPng, initialsInk, type IconKind, type IconSource } from './icons.server.ts';
import { iconTagOf } from '#lib/social/site.ts';

const community = (over: Partial<Extract<IconSource, { kind: 'community' }>> = {}): IconSource => ({
  kind: 'community',
  id: 'c1',
  name: 'Bonfire',
  slug: 'bonfire',
  accent: '#e8875b',
  iconVersion: 0,
  loadIcon: async () => null,
  ...over,
});

describe('manifest per host', () => {
  test('a community installs under its own name, opening its app', () => {
    const m = buildManifest({ kind: 'community', name: 'Meadow allotments', description: '', iconTag: '3-abc', background: '#fff' });
    expect(m.name).toBe('Meadow allotments');
    expect(m.short_name.length).toBeLessThanOrEqual(12);
    expect(m.start_url).toBe('/home');
    expect(m.description).toContain('Meadow allotments');
    expect(JSON.stringify(m)).not.toContain('Dog Park');
    for (const icon of m.icons) expect(icon.src).toEndWith('?v=3-abc');
    for (const size of ['192x192', '512x512']) {
      expect(m.icons.some((i) => i.sizes === size && i.purpose === 'any')).toBe(true);
      expect(m.icons.some((i) => i.sizes === size && i.purpose === 'maskable')).toBe(true);
    }
  });

  test('the platform installs as itself', () => {
    const m = buildManifest({ kind: 'platform', background: '#fff' });
    expect(m.name).toBe('Dog Park');
    expect(m.start_url).toBe('/');
  });

  test('short names keep whole words', () => {
    expect(shortName('Bonfire')).toBe('Bonfire');
    expect(shortName('Riverside tenants union')).toBe('Riverside');
  });
});

describe('icons per community', () => {
  const sizes: [IconKind, number][] = [['any-192', 192], ['any-512', 512], ['maskable-512', 512], ['apple', 180], ['favicon', 48], ['badge', 96]];

  test('each kind is a PNG of its size', async () => {
    for (const [kind, size] of sizes) {
      const meta = await sharp(await iconPng(community(), kind)).metadata();
      expect({ kind, got: [meta.format, meta.width, meta.height] }).toEqual({ kind, got: ['png', size, size] });
    }
  });

  test('two communities get different icons, and a new look a new one', async () => {
    const bonfire = await iconPng(community(), 'any-192');
    const meadow = await iconPng(community({ id: 'c2', name: 'Meadow', slug: 'meadow', accent: '#6fae8c' }), 'any-192');
    const recolored = await iconPng(community({ accent: '#5b7be8' }), 'any-192');
    expect(bonfire.equals(meadow)).toBe(false);
    expect(bonfire.equals(recolored)).toBe(false);
  });

  test('a community’s own picture is used when it has one', async () => {
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const png = await iconPng(community({ id: 'c3', iconVersion: 2, loadIcon: async () => red }), 'any-192');
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([255, 0, 0]);
  });

  // The letters fill a third or more of the icon: large text, whose AA ratio is 3:1.
  test('initials stay readable on any accent', () => {
    for (const accent of ['#e8875b', '#6fae8c', '#ffe066', '#1b1b3a', '#ffffff', '#000000', '#8a5cf6', '#808080', '#3fa7d6']) {
      expect(contrastRatio(initialsInk(accent), accent)).toBeGreaterThanOrEqual(3);
    }
  });

  test('an icon’s URL changes whenever the drawn icon would', () => {
    const tag = iconTagOf(0, '#e8875b', 'Bonfire');
    expect(iconTagOf(0, '#E8875B', 'Bonfire')).toBe(tag);
    for (const other of [iconTagOf(1, '#e8875b', 'Bonfire'), iconTagOf(0, '#5b7be8', 'Bonfire'), iconTagOf(0, '#e8875b', 'Campfire')]) expect(other).not.toBe(tag);
  });

  test('an icon is kept for ever only at the version it was asked for', () => {
    expect(iconCacheControl('4', 4)).toContain('immutable');
    expect(iconCacheControl('3', 4)).not.toContain('immutable');
    expect(iconCacheControl(null, 4)).not.toContain('immutable');
  });
});
