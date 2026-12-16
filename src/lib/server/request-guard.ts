/**
 * The checks `hooks.server.ts` makes on a request before anything reads it: the body limit and
 * the cross-site write lock, sibling communities included. Kept free of SvelteKit so a test can hold every case.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface GuardedRequest {
	method: string;
	pathname: string;
	headers: Headers;
	/** The origin of the host this request came to (`<platform scheme>://<Host>`). */
	siteOrigin: string;
	/** The request carries a session cookie. */
	signedIn: boolean;
	/** One of the social space's upload routes, which may take up to 500 MB and count it themselves. */
	upload: boolean;
	/** The site's own body limit, in bytes. */
	bodyLimit: number;
}

export interface Refusal {
	status: 403 | 411 | 413;
	message: string;
}

const isXrpcPath = (pathname: string) => pathname === '/xrpc' || pathname.startsWith('/xrpc/');
const isFederationPath = (pathname: string) => pathname.startsWith('/federation/');

/** A member of another deployment's upload, through their app: held to the same limits as the upload route here. */
export const isFederatedUpload = (method: string, pathname: string): boolean => method === 'POST' && pathname === '/federation/api/media';
// `/remote/<host>/…` is the API of another deployment, passed on (packages/api/src/federation/app): the same rule.
const isApiPath = (pathname: string) => pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/remote/');

/** An upload to another deployment's media route, passed on as it arrives; the API bounds it as its own uploads. */
export const isRemoteUpload = (method: string, pathname: string): boolean =>
	method === 'POST' && /^\/remote\/[^/]+\/api\/media$/.test(pathname);

/** Why the request is refused, or null to let it through. */
export function refusal(request: GuardedRequest): Refusal | null {
	if (SAFE_METHODS.has(request.method)) return null;

	// The server lets bodies of up to 500 MB in, for the upload routes. Everything else is held to
	// the site's limit by its declared length; a body sent without one (chunked) is refused, since
	// nothing on the site sends one and it could not be measured before it is read.
	if (!request.upload) {
		const length = request.headers.get('content-length');
		if (length === null && request.headers.has('transfer-encoding')) {
			return { status: 411, message: 'Send the request with a Content-Length.' };
		}
		if (Number(length) > request.bodyLimit) {
			return { status: 413, message: 'That is too large to send here.' };
		}
	}

	// A request that changes something must come from this host's own pages. Communities are
	// sibling hosts of one site, so a browser sends their Lax cookies along on a sibling's POST:
	// the Origin is what tells them apart. Any write that names another origin is refused, for
	// every method and content type (SvelteKit's own check covers form posts only). With a session
	// cookie, or anywhere under /api or /remote, a write must also name this origin, so one with no Origin
	// at all does not pass either. /xrpc is not held to it: the group host calls it server to
	// server, with no cookie and no Origin, and those routes check their own signed tokens. Nor is
	// /federation: other deployments call it, with a session token and never a cookie.
	if (isXrpcPath(request.pathname) || isFederationPath(request.pathname)) return null;
	const origin = request.headers.get('origin');
	if (origin !== null && origin !== request.siteOrigin) {
		return { status: 403, message: 'Cross-site request refused.' };
	}
	if ((request.signedIn || isApiPath(request.pathname)) && origin === null) {
		return { status: 403, message: 'Cross-site request refused.' };
	}
	return null;
}
