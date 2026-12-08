// The canonical share link is `<origin>/e/<token>` (what the API hands out and the phone apps
// claim). On the web it opens the shared-event page.
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
  redirect(307, `/events/shared/${encodeURIComponent(params.token)}`);
};
