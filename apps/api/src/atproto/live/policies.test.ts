/** Space policies follow roles: each power's writes become grants in the space it writes to. */

import { describe, expect, test } from 'bun:test';
import { BUILTIN_ROLES, NSID, POWER_PERMISSIONS } from '@dogpark/shared';
import { boardPolicy, channelPolicy, eventsPolicy, readRolesOf, samePolicy } from './policies.ts';

const roles = [
  { roleId: BUILTIN_ROLES.admin, permissions: ['include:org.atgrp.authManageAdmin', 'space:*?collection=*'] },
  { roleId: BUILTIN_ROLES.member, permissions: [] },
  { roleId: BUILTIN_ROLES.app, permissions: [] },
  { roleId: 'host', permissions: [...POWER_PERMISSIONS.manageEvents] },
  { roleId: 'keeper', permissions: [...POWER_PERMISSIONS.manageGroup] },
];

describe('policies', () => {
  test('board: members write, the indexer reads, settings writers get a grant', () => {
    const p = boardPolicy(roles, true);
    expect(p.publicRead).toBe(true);
    expect(p.grants.find((g) => g.role === 'member')).toEqual({ role: 'member', read: true, write: true });
    expect(p.grants.find((g) => g.role === BUILTIN_ROLES.app)).toEqual({ role: BUILTIN_ROLES.app, read: true });
    expect(p.grants.find((g) => g.role === 'keeper')?.permissions).toEqual([`space:${NSID.boardSpace}?collection=${NSID.settings}&collection=${NSID.flair}`]);
    expect(p.grants.find((g) => g.role === 'admin')?.permissions).toEqual([`space:${NSID.boardSpace}?collection=*`]);
    expect(p.grants.some((g) => g.role === 'host')).toBe(false);
  });

  test('events: only event managers write as the group', () => {
    const p = eventsPolicy(roles, false);
    expect(p.publicRead).toBeUndefined();
    expect(p.grants.find((g) => g.role === 'host')?.permissions).toEqual([`space:${NSID.eventsSpace}?collection=${NSID.event}`]);
    expect(p.grants.find((g) => g.role === 'member')?.write).toBeUndefined();
  });

  test('channel read roles round-trip, and admins-only reads back as such', () => {
    expect(readRolesOf(channelPolicy(roles, []))).toEqual([]);
    expect(readRolesOf(channelPolicy(roles, ['host']))).toEqual(['host']);
    expect(readRolesOf(channelPolicy(roles, [BUILTIN_ROLES.admin]))).toEqual([BUILTIN_ROLES.admin]);
  });

  test('samePolicy ignores order', () => {
    const p = boardPolicy(roles, false);
    expect(samePolicy({ ...p, grants: [...p.grants].reverse() }, p)).toBe(true);
    expect(samePolicy(boardPolicy(roles, true), p)).toBe(false);
  });
});
