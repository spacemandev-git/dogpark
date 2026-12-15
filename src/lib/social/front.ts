/**
 * What a community's public front page shows a signed-out visitor: its own groups that are both
 * listed and public, and the newest posts of its home group when that group's board is public.
 * Pure, so the rule is tested on its own: nothing from another community, nothing private, nothing
 * unlisted, nothing hidden by a moderator.
 */

export interface FrontGroupRow {
	did: string;
	handle: string;
	name: string;
	description: string;
	avatarUrl: string;
	visibility: string;
	listed: boolean;
	memberCount: number;
}

export interface FrontPostRow {
	uri: string;
	groupDid: string;
	text: string;
	authorName: string;
	createdAt: number;
	hidden: boolean;
}

export interface FrontPage {
	/** The home group: how many belong and how to join. Null while it is not public. */
	home: { name: string; description: string; memberCount: number; joinPolicy: string } | null;
	groups: { handle: string; name: string; description: string; memberCount: number }[];
	posts: { text: string; authorName: string; createdAt: number }[];
}

/** How many of each the page shows. */
export const FRONT_GROUPS = 12;
export const FRONT_POSTS = 3;

export function frontPage(
	community: { homeGroupDid: string | null; groupDids: readonly string[] },
	groups: readonly (FrontGroupRow & { joinPolicy?: string })[],
	posts: readonly FrontPostRow[]
): FrontPage {
	const ours = new Set(community.groupDids);
	const isPublic = (g: FrontGroupRow) => ours.has(g.did) && g.listed && g.visibility === 'public';
	const homeRow = groups.find((g) => g.did === community.homeGroupDid && isPublic(g));
	return {
		home: homeRow ? { name: homeRow.name, description: homeRow.description, memberCount: homeRow.memberCount, joinPolicy: homeRow.joinPolicy ?? '' } : null,
		groups: groups
			.filter((g) => isPublic(g) && g.did !== community.homeGroupDid)
			.sort((a, b) => b.memberCount - a.memberCount)
			.slice(0, FRONT_GROUPS)
			.map((g) => ({ handle: g.handle, name: g.name, description: g.description, memberCount: g.memberCount })),
		posts: homeRow
			? posts
					.filter((p) => p.groupDid === homeRow.did && !p.hidden)
					.sort((a, b) => b.createdAt - a.createdAt)
					.slice(0, FRONT_POSTS)
					.map((p) => ({ text: p.text, authorName: p.authorName, createdAt: p.createdAt }))
			: []
	};
}
