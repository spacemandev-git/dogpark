// Build and dev-server config for the Dog Park web app: a SvelteKit SPA served by apps/api from `build`.
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// The API the dev server forwards to; `API_PORT` matches the port `bun run dev` gives the API.
const API = `http://localhost:${process.env.API_PORT ?? 8787}`;

export default defineConfig(({ mode }) => ({
  plugins: [
    sveltekit({
      compilerOptions: {
        runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true),
      },
      // Every URL falls back to index.html; apps/api serves it for any path it does not own.
      adapter: adapter({ fallback: 'index.html' }),
      // Registered by the app itself (lib/data/platform.ts), and only when push is turned on.
      serviceWorker: { register: false },
    }),
  ],
  define: {
    // The fixture gallery ships only in development, or in a build made with DOGPARK_GALLERY=1 for review.
    __DOGPARK_GALLERY__: JSON.stringify(mode === 'development' || process.env.DOGPARK_GALLERY === '1'),
  },
  server: {
    proxy: {
      '/api': API,
      '/auth': API,
      '/media': API,
      '/map': API,
      '/xrpc': API,
    },
  },
}));
