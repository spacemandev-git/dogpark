// One gallery entry. Gated like the index; see ../+page.ts.
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params }) => {
  if (__DOGPARK_GALLERY__) {
    const { default: EntryView } = await import('#lib/gallery/GalleryEntryView.svelte');
    return { EntryView, id: params.entry };
  }
  error(404, 'Not found');
};
