/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Makes the app installable and, when the server can't be reached, opens a quick-log page (/offline)
// so something can still be logged and sent later.
// What is cached here is only the app's own build files, static files and that one page (the same for
// everyone, with no data in it): pages and data always come from the server, so nothing private is
// stored by this file and nothing goes stale. The one exception to "nothing on the phone" lives in
// the page's own storage (src/lib/offline/store.ts, not here): the titles of list items and the names
// of lists, kept so an item can be found offline, plus logs waiting to be sent. Nothing else.
import { build, files, prerendered, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `tracker-${version}`;
const OFFLINE = '/offline';
const ASSETS = new Set([...build, ...files, ...prerendered]);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll([...ASSETS]))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const req = event.request;
	if (req.method !== 'GET') return;
	const url = new URL(req.url);
	if (url.origin !== sw.location.origin) return;

	// Pages: always the network. When it can't be reached, go to the offline page: a redirect (rather
	// than showing it under the old address) so the page runs at its own address, and knows where to
	// go back to. The offline page itself comes from the cache, so it opens at once.
	if (req.mode === 'navigate') {
		if (url.pathname === OFFLINE) {
			event.respondWith(caches.match(OFFLINE, { ignoreSearch: true }).then((hit) => hit ?? fetch(req)));
			return;
		}
		event.respondWith(
			fetch(req).catch(async () => {
				if (!(await caches.match(OFFLINE))) return Response.error();
				const from = encodeURIComponent(url.pathname + url.search);
				return Response.redirect(new URL(`${OFFLINE}?from=${from}`, sw.location.origin).href, 302);
			})
		);
		return;
	}

	// Build and static files never change under the same name, so the cached copy is fine
	if (ASSETS.has(url.pathname)) {
		event.respondWith(caches.match(url.pathname).then((hit) => hit ?? fetch(req)));
	}
	// Everything else (data, images, API) goes straight to the server as usual
});
