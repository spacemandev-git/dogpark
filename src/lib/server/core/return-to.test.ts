/** `safeReturnTo`: paths that only become another host once they are resolved. */

import { expect, test } from 'bun:test';
import { safeReturnTo } from './return-to.ts';

test('a path that resolves to //host is refused', () => {
	for (const bad of ['/.//evil.example', '/./\t/evil.example', '/a/..//evil.example/x', '/%2e//evil.example']) {
		expect(safeReturnTo(bad, '/home')).toBe('/home');
	}
	expect(safeReturnTo('/a/./b/../c?x=1')).toBe('/a/c?x=1');
});
