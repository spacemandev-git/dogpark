// One gallery entry. Gated like the index; see ../+page.ts.
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const ssr = !import.meta.env.DEV;

export const load: PageLoad = async ({ params }) => {
  if (import.meta.env.DEV) {
    const { default: EntryView } = await import('#lib/social/gallery/GalleryEntryView.svelte');
    return { EntryView, id: params.entry };
  }
  error(404, 'Not found');
};
