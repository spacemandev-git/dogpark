/**
 * The settings in vite.config.ts that must follow the social API: the largest body the server lets
 * in, and the players the Content-Security-Policy allows in an iframe.
 */

import { describe, expect, test } from 'bun:test';
import { LIMITS, PLAYER_ORIGINS } from '@dogpark/shared';

const viteConfig = await Bun.file(new URL('../../../../vite.config.ts', import.meta.url)).text();

describe('vite.config.ts', () => {
	test('the server lets in the largest upload plus 1 MiB of envelope, and no more', () => {
		const match = /const MAX_REQUEST_BODY = (\d+) \* 1024 \* 1024;/.exec(viteConfig);
		expect(match).not.toBeNull();
		expect(Number(match![1]) * 1024 * 1024).toBe(LIMITS.uploadHardMaxBytes + 1024 * 1024);
	});

	// The API builds players only on PLAYER_ORIGINS (held there by its embed tests).
	test('frame-src allows exactly the shared PLAYER_ORIGINS', () => {
		const block = /'frame-src': \[([^\]]*)\]/.exec(viteConfig)?.[1] ?? '';
		const allowed = new Set([...block.matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1]));
		expect(allowed).toEqual(new Set<string>(PLAYER_ORIGINS));
	});
});
