// /g/<handle>/admin opens the first section.
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
  redirect(307, `/g/${encodeURIComponent(params.handle)}/admin/settings`);
};
