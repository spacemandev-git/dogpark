/** Tests for clearing the retired ZIP codes and ZIP rules at boot. */

import { describe, expect, test } from 'bun:test';
import { createMemoryLogger } from './logger.ts';
import { retireZipCodes } from './retire-zip.ts';
import { createMemoryIndex } from './testing/memory-index.ts';

describe('retireZipCodes', () => {
  test('empties every code and rule once, and logs only counts', async () => {
    const index = createMemoryIndex();
    const user = (did: string) => ({ did, handle: `${did.slice(-4)}.test`, displayName: '', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
    await index.putUser(user('did:plc:aaaa'));
    await index.putUser(user('did:plc:bbbb'));
    await index.putUserPrivate({ did: 'did:plc:aaaa', zip: '94110', zipUpdatedAt: 5, onboarded: true, keyBackup: 'kb', location: '' });
    await index.putUserPrivate({ did: 'did:plc:bbbb', zip: '', zipUpdatedAt: 0, onboarded: true, keyBackup: '', location: '' });
    const group = { handle: '', name: 'G', description: '', avatarUrl: '', bannerUrl: '', visibility: 'public', joinPolicy: 'open', listed: true, area: '', createdAt: 0, updatedAt: 0 };
    await index.putGroup({ did: 'did:plc:g1', ...group, zipMode: 'allow', zipList: '["941"]' });
    await index.putGroup({ did: 'did:plc:g2', ...group, zipMode: 'off', zipList: '[]' });
    const log = createMemoryLogger();

    expect(await retireZipCodes(index, log)).toEqual({ people: 1, groups: 1 });
    expect(index.getUserPrivate('did:plc:aaaa')).toEqual({ did: 'did:plc:aaaa', zip: '', zipUpdatedAt: 0, onboarded: true, keyBackup: 'kb', location: '' });
    expect(index.getGroup('did:plc:g1')).toMatchObject({ zipMode: 'off', zipList: '[]', name: 'G' });
    expect(log.lines.join('\n')).not.toContain('941');

    expect(await retireZipCodes(index, log)).toEqual({ people: 0, groups: 0 });
  });
});
