import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter({ precompress: true }),
		// Plex posts its webhook as a cross-site form, so this check is done by hand in hooks.server.ts (it
		// covers everything except /api/plex/webhook/)
		csrf: { trustedOrigins: ['*'] },
		csp: {
			mode: 'auto',
			directives: {
				'default-src': ['self'],
				// wasm-unsafe-eval lets the barcode scanner compile its (self-hosted) WebAssembly decoder
				// The hash allows only Svelte's own `onerror="this.__e=event"` on server-rendered images, which
				// catches an image that fails before the page hydrates so its fallback still runs
				'script-src': [
					'self',
					'wasm-unsafe-eval',
					'unsafe-hashes',
					'sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I='
				],
				'style-src': ['self', 'unsafe-inline'],
				// Linked images and provider artwork (TMDB, IGDB, BGG, Cover Art Archive) load from anywhere
				'img-src': ['self', 'data:', 'blob:', 'https:', 'http:'],
				'media-src': ['self', 'blob:'],
				'connect-src': ['self'],
				'font-src': ['self'],
				'object-src': ['none'],
				'base-uri': ['self'],
				'form-action': ['self'],
				'frame-ancestors': ['self']
			}
		}
	}
};

export default config;
