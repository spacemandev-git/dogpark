import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

/**
 * The largest request body the server lets in: the social space's uploads, up to 500 MB
 * (`LIMITS.uploadHardMaxBytes` in packages/shared) plus 1 MiB of multipart envelope. Only
 * its two upload routes may use it; `hooks.server.ts` holds every other request to the site's
 * own 6 MB. A BODY_SIZE_LIMIT in the environment would override this, so fly.toml sets none.
 */
const MAX_REQUEST_BODY = 501 * 1024 * 1024;

export default defineConfig({
	// Lets several dev servers run from this one checkout without sharing a dependency cache, or the
	// files SvelteKit generates (below), which hold each server's own environment.
	cacheDir: process.env.VITE_CACHE_DIR || undefined,
	// The dev server answers on 127.0.0.1 (which `http://localhost:5173` also reaches) instead of
	// Vite's default `localhost`, which on macOS listens on IPv6 only. atproto's loopback OAuth
	// client may only return to 127.0.0.1, so /login sends the browser there.
	server: { host: '127.0.0.1' },
	plugins: [
		sveltekit({
			outDir: process.env.SVELTE_KIT_DIR || '.svelte-kit',
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// The production build is a standalone Bun server: `bun run --bun build`, then `bun ./build`.
			// adapter-bun needs Bun 1.4 or newer to build; `vite dev` runs on any runtime.
			adapter: adapter({
				precompress: true,
				serverOptions: {
					maxRequestBodySize: MAX_REQUEST_BODY,
					// Bun's default closes a connection after 10 s with no bytes either way, and an
					// upload answers only once it has been compressed, which for a large video takes
					// minutes. 255 s is Bun's ceiling; the old social server ran with the same.
					// (adapter-bun lifts it entirely for text/event-stream answers.)
					idleTimeout: 255
				}
			}),

			// What a page may load, and from where. Everything is served by this site except the
			// players of links posted in a community, loaded only after a click. SvelteKit adds the
			// nonce or hash for its own inline script. This is the policy of every host; the platform
			// host's pages get a few more sources at request time (`src/lib/server/csp.ts`).
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					// Inline `style` attributes carry per-element values (accent colours, bar widths).
					'style-src': ['self', 'unsafe-inline'],
					// blob: is also the social space's decrypted chat pictures and upload previews.
					// Map tiles are this site's own (/map/tiles), so Leaflet needs nothing more.
					'img-src': ['self', 'data:', 'blob:'],
					// Vite inlines the smallest font subsets into the stylesheet as data: URLs.
					'font-src': ['self', 'data:'],
					// blob:: chat audio and video, decrypted in the page before they play.
					'media-src': ['self', 'blob:'],
					'connect-src': ['self'],
					'worker-src': ['self'],
					'manifest-src': ['self'],
					// The players of the social space's link previews, exactly the hosts
					// packages/api/src/embed/providers.ts builds player URLs on.
					'frame-src': [
						'https://www.youtube-nocookie.com',
						'https://player.vimeo.com',
						'https://open.spotify.com',
						'https://w.soundcloud.com',
						'https://www.loom.com'
					],
					'form-action': ['self'],
					'frame-ancestors': ['none'],
					'base-uri': ['self'],
					'object-src': ['none']
				}
			}
		})
	]
});
