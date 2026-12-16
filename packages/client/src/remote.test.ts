// A group elsewhere: its paths are rebased in answers, and nothing else is.
import { expect, test } from 'bun:test';
import { rebasePaths } from './remote.ts';

test('home paths move under the prefix, text and outside links stay', () => {
  const prefix = '/remote/oniondao.dev';
  const row = {
    avatarUrl: '/avatars/acc1?v=3',
    media: [{ id: 'm1', url: '/media/m1' }, { thumb: '/media/m1/thumb' }],
    embed: { image: '/api/embed/image?url=https%3A%2F%2Fexample.org%2Fa.png', url: 'https://example.org/a' },
    text: 'see /media/m1 for the photo',
    other: '/g/plots',
    count: 3,
    when: null,
  };
  expect(rebasePaths(row, prefix)).toEqual({
    avatarUrl: '/remote/oniondao.dev/avatars/acc1?v=3',
    media: [{ id: 'm1', url: '/remote/oniondao.dev/media/m1' }, { thumb: '/remote/oniondao.dev/media/m1/thumb' }],
    embed: { image: '/remote/oniondao.dev/api/embed/image?url=https%3A%2F%2Fexample.org%2Fa.png', url: 'https://example.org/a' },
    text: 'see /media/m1 for the photo',
    other: '/g/plots',
    count: 3,
    when: null,
  });
  // A path that tries to climb out of its route is not a home path.
  expect(rebasePaths('/media/../api/me', prefix)).toBe('/media/../api/me');
});
