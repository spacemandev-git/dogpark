/**
 * Buttons a part of the site adds to the nav bar while it is showing. The social space uses it on
 * phones, where its own rail is hidden: "Find people" and Settings sit in the bar, one tap away,
 * beside the menu button. The nav draws them (`SiteNav.svelte`), in its own style, so nothing from
 * the social space's theme has to work outside the social root.
 *
 * Set from the browser only (a component's `onMount`), so nothing is shared between requests on
 * the server.
 */

export interface NavTool {
	id: string;
	/** The button's accessible name and tooltip; the bar shows only the icon. */
	label: string;
	icon: 'search' | 'settings';
	/** A link to a page, or… */
	href?: string;
	/** …something that opens in place. */
	onclick?: () => void;
	/** What `onclick` opens, for `aria-haspopup`. */
	popup?: 'dialog' | 'menu';
}

class NavTools {
	items = $state.raw<readonly NavTool[]>([]);
}

export const navTools = new NavTools();

/** Shows `items` in the nav bar. Answers the function that takes them out again. */
export function showNavTools(items: readonly NavTool[]): () => void {
	navTools.items = items;
	return () => {
		// Only if they are still the ones showing: a newer set may have replaced them.
		if (navTools.items === items) navTools.items = [];
	};
}
