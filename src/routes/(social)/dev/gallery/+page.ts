// The gallery exists only in development builds. `import.meta.env.DEV` is replaced by a constant
// when Vite builds, so in a production build this branch is `if (false)`: the import, and every
// fixture behind it, drop out of the bundle and the page is a 404.
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// Rendered on the server in a production build only, so the 404 is the response's real status
// (the social space otherwise renders in the browser, behind a 200 page shell).
export const ssr = !import.meta.env.DEV;

export const load: PageLoad = async () => {
  if (import.meta.env.DEV) {
    const { default: Index } = await import('#lib/social/gallery/GalleryIndex.svelte');
    return { Index };
  }
  error(404, 'Not found');
};
