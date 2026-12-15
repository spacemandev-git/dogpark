/**
 * The community's public front page, for visitors who are not signed in: read straight from the
 * index's tables, then narrowed by `frontPage` to what anyone may see.
 */

import { communities } from '#lib/server/site.ts';
import { sql } from '#lib/server/db/index.ts';
import { FRONT_POSTS, frontPage, type FrontGroupRow, type FrontPostRow } from '#lib/social/front.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	if (locals.site.kind !== 'community') return { front: frontPage({ homeGroupDid: null, groupDids: [] }, [], []) };
	const community = locals.site.community;
	const groupDids = [...communities().groupsOf(community.id)];
	const groups = await sql<(FrontGroupRow & { joinPolicy: string })[]>`
		SELECT did, handle, name, description, avatar_url, visibility, listed, member_count, join_policy
		  FROM social_groups WHERE did = ANY(${groupDids})
	`;
	const posts = community.homeGroupDid
		? await sql<FrontPostRow[]>`
				SELECT p.uri, p.group_did, p.text, p.created_at, p.hidden, coalesce(u.display_name, '') AS author_name
				  FROM social_posts p LEFT JOIN social_users u ON u.did = p.author_did
				 WHERE p.group_did = ${community.homeGroupDid} AND NOT p.hidden
				 ORDER BY p.seq DESC LIMIT ${FRONT_POSTS}
			`
		: [];
	// The same for every visitor, and it changes slowly.
	if (!locals.user) setHeaders({ 'Cache-Control': 'public, max-age=60' });
	return { front: frontPage({ homeGroupDid: community.homeGroupDid, groupDids }, groups, posts) };
};
