/** The social scope list, and reading a granted scope for it. */

import { describe, expect, test } from 'bun:test';
import { grantsSocial, SOCIAL_ADMIN_RPC, SOCIAL_SCOPE, SOCIAL_SCOPES } from './oauth-scope.ts';

const ADMIN = SOCIAL_ADMIN_RPC.map((lxm) => `rpc:${lxm}?aud=*`);

describe('the social scope', () => {
  test('two permission sets and the eleven group-host methods, one string', () => {
    expect(SOCIAL_SCOPES.slice(0, 2)).toEqual(['include:space.dogpark.authFull', 'include:org.atgrp.authParticipate']);
    expect(SOCIAL_SCOPES.slice(2)).toEqual(ADMIN);
    expect(SOCIAL_ADMIN_RPC).toHaveLength(11);
    expect(SOCIAL_ADMIN_RPC).toContain('org.atgrp.internal.redeemAdmission');
    // Every community's last provisioning step; missing, no /start ever finishes.
    expect(SOCIAL_ADMIN_RPC).toContain('org.atgrp.internal.updateGroupHandle');
    expect(SOCIAL_SCOPE).toBe(SOCIAL_SCOPES.join(' '));
    expect(SOCIAL_SCOPE).not.toContain('atproto');
  });
});

describe('grantsSocial', () => {
  test('the scope as asked counts', () => {
    expect(grantsSocial(`atproto account:email ${SOCIAL_SCOPE}`)).toBe(true);
  });

  test('the permission sets expanded by the PDS count, in either rpc spelling', () => {
    const expanded = [
      'atproto',
      'repo:space.dogpark.post?action=create',
      'rpc?lxm=org.atgrp.requestJoin&lxm=org.atgrp.leaveGroup&aud=did:web:groups.example%23atgrp',
      ...SOCIAL_ADMIN_RPC.map((lxm) => `rpc?lxm=${lxm}&aud=*`),
    ].join(' ');
    expect(grantsSocial(expanded)).toBe(true);
  });

  test('today\'s sign-in scope, a missing set, or an admin method short is not enough', () => {
    expect(grantsSocial('atproto account:email')).toBe(false);
    expect(grantsSocial('atproto transition:email')).toBe(false);
    expect(grantsSocial(['atproto', 'include:org.atgrp.authParticipate', ...ADMIN].join(' '))).toBe(false);
    expect(grantsSocial(['atproto', 'include:space.dogpark.authFull', ...ADMIN].join(' '))).toBe(false);
    expect(grantsSocial(['atproto', 'include:space.dogpark.authFull', 'include:org.atgrp.authParticipate', ...ADMIN.slice(1)].join(' '))).toBe(false);
  });

  test('an admin method granted for one audience only is not enough', () => {
    const scoped = ADMIN.map((s, i) => (i === 0 ? s.replace('aud=*', 'aud=did:web:groups.example') : s));
    expect(grantsSocial(['atproto', 'include:space.dogpark.authFull', 'include:org.atgrp.authParticipate', ...scoped].join(' '))).toBe(false);
  });

  test('the admin methods alone do not stand in for the participation set', () => {
    expect(grantsSocial(['atproto', 'include:space.dogpark.authFull', ...ADMIN].join(' '))).toBe(false);
  });
});
