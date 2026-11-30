/**
 * Cross-site request check. SvelteKit's own one is switched off (svelte.config.js) because Plex
 * posts its webhook cross-site with no Origin header, so this is the same idea applied to every
 * write request, whatever its content type, minus that one address.
 */
export type CsrfInput = {
	method: string;
	pathname: string;
	/** Origin request header */
	origin: string | null;
	/** Sec-Fetch-Site request header */
	secFetchSite: string | null;
	/** The app's own origin (event.url.origin) */
	urlOrigin: string;
	isDev: boolean;
};

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PREFIX = '/api/plex/webhook/';

/** True when the request is a write that must be refused with 403. */
export function isCrossSiteWrite(r: CsrfInput) {
	if (r.isDev || !WRITE_METHODS.has(r.method.toUpperCase())) return false;
	if (r.pathname.startsWith(EXEMPT_PREFIX)) return false;
	if (r.origin !== null) return r.origin !== r.urlOrigin;
	return r.secFetchSite !== 'same-origin';
}
