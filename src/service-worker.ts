/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Makes the app installable and shows a friendly page when the server can't be reached.
// Only the app's own build files and static files are cached: pages and data always come from the
// server, so nothing private is ever stored on the phone and nothing goes stale.
import { build, files, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `tracker-${version}`;
const OFFLINE = '/offline.html';
const ASSETS = new Set([...build, ...files]);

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

	// Pages: always the network; the offline page only when it can't be reached
	if (req.mode === 'navigate') {
		event.respondWith(fetch(req).catch(async () => (await caches.match(OFFLINE)) ?? Response.error()));
		return;
	}

	// Build and static files never change under the same name, so the cached copy is fine
	if (ASSETS.has(url.pathname)) {
		event.respondWith(caches.match(url.pathname).then((hit) => hit ?? fetch(req)));
	}
	// Everything else (data, images, API) goes straight to the server as usual
});
