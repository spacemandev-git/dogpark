// The gallery exists only in builds with __DOGPARK_GALLERY__ (development, or DOGPARK_GALLERY=1);
// elsewhere the branch is constant-false, so the import and every fixture behind it drop out of the bundle.
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = async () => {
  if (__DOGPARK_GALLERY__) {
    const { default: Index } = await import('#lib/gallery/GalleryIndex.svelte');
    return { Index };
  }
  error(404, 'Not found');
};
