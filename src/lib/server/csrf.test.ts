import { describe, expect, it } from 'vitest';
import { isCrossSiteWrite, type CsrfInput } from './csrf';

const ORIGIN = 'https://tracker.example.com';
const base: CsrfInput = {
	method: 'POST',
	pathname: '/api/items',
	origin: ORIGIN,
	secFetchSite: null,
	urlOrigin: ORIGIN,
	isDev: false
};
const check = (o: Partial<CsrfInput>) => isCrossSiteWrite({ ...base, ...o });

describe('cross-site write check', () => {
	it('lets same-origin writes through', () => {
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(check({ method })).toBe(false);
	});

	it('refuses a foreign or opaque Origin on every write method', () => {
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
			expect(check({ method, origin: 'https://evil.example' })).toBe(true);
		}
		expect(check({ origin: 'null' })).toBe(true);
		expect(check({ origin: 'http://tracker.example.com' })).toBe(true);
	});

	it('does not depend on the content type (JSON posts are checked too)', () => {
		// the function takes no content type: a cross-site JSON post is refused like any other
		expect(check({ origin: 'https://evil.example', pathname: '/api/log' })).toBe(true);
	});

	it('without Origin, needs Sec-Fetch-Site: same-origin', () => {
		expect(check({ origin: null, secFetchSite: 'same-origin' })).toBe(false);
		expect(check({ origin: null, secFetchSite: 'cross-site' })).toBe(true);
		expect(check({ origin: null, secFetchSite: 'same-site' })).toBe(true);
		expect(check({ origin: null, secFetchSite: 'none' })).toBe(true);
		expect(check({ origin: null, secFetchSite: null })).toBe(true);
	});

	it('never looks at reads', () => {
		for (const method of ['GET', 'HEAD', 'OPTIONS']) {
			expect(check({ method, origin: 'https://evil.example' })).toBe(false);
		}
	});

	it('exempts only the Plex webhook', () => {
		expect(check({ pathname: '/api/plex/webhook/secret', origin: null })).toBe(false);
		expect(check({ pathname: '/api/plex/webhook/secret', origin: 'https://evil.example' })).toBe(false);
		expect(check({ pathname: '/api/plex/other', origin: null })).toBe(true);
		expect(check({ pathname: '/api/plex/webhook', origin: null })).toBe(true);
	});

	it('is off in dev', () => {
		expect(check({ isDev: true, origin: 'https://evil.example' })).toBe(false);
	});
});
