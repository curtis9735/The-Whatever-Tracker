import fs from 'node:fs';
import path from 'node:path';
import { error, json, redirect, text, type Handle, type ServerInit } from '@sveltejs/kit';
import { building, dev } from '$app/environment';
import { cfg } from '$lib/server/config';
import { db } from '$lib/server/db';
import {
	SESSION_COOKIE,
	ensureSetupCode,
	setSessionCookie,
	userCount,
	validateSessionToken
} from '$lib/server/auth';
import { recovery } from '$lib/server/recovery';
import { isCrossSiteWrite } from '$lib/server/csrf';
import { startBackupScheduler } from '$lib/server/backup';
import { migrateRatingsToLogs } from '$lib/server/services/ratings-migration';
import { migratePriceToField } from '$lib/server/services/price-migration';
import { startReleaseScheduler } from '$lib/server/services/releases';
import { startLastfmScheduler } from '$lib/server/services/lastfm-sync';
import { startListenbrainzScheduler } from '$lib/server/services/listenbrainz-sync';
import { startWatchingScheduler } from '$lib/server/services/watching';

export const init: ServerInit = async () => {
	// The build prerenders the offline page: no database, schedulers or folders needed for that
	if (building) return;
	const c = cfg();
	for (const dir of [c.dataDir, c.uploadsDir, c.backupsDir, c.tmpDir]) fs.mkdirSync(dir, { recursive: true });
	db(); // opens the database and applies migrations
	// Once: ratings and notes that were kept on items move onto logs (after a backup of the database)
	try {
		migrateRatingsToLogs();
	} catch (e) {
		console.error(
			'[migrate] moving ratings and notes onto logs failed; it will try again at the next start',
			e
		);
	}
	// Once: "Price paid" becomes a log field of each list (after a backup of the database)
	try {
		migratePriceToField();
	} catch (e) {
		console.error('[migrate] making price paid a list field failed; it will try again at the next start', e);
	}
	// Leftover import uploads older than a day
	for (const f of fs.readdirSync(c.tmpDir)) {
		const p = path.join(c.tmpDir, f);
		if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { force: true });
	}
	ensureSetupCode();
	recovery.start();
	startBackupScheduler();
	startReleaseScheduler();
	startWatchingScheduler();
	startLastfmScheduler();
	startListenbrainzScheduler();
	console.log(`[startup] data directory: ${c.dataDir}`);
};

// /s/ is the read-only share links: the secret in the address is the only thing that opens them
// /api/plex/ is Plex's webhook: the secret in its address is the only thing that lets an event in
// /offline is the quick-log page the phone shows when the server can't be reached: it is the same for
// everyone and holds no data (it reads the phone's own storage), so it must open without signing in
const PUBLIC_PATHS = ['/login', '/setup', '/api/health', '/s', '/api/plex', '/offline'];

export const handle: Handle = async ({ event, resolve }) => {
	// SvelteKit's own check is switched off (svelte.config.js) so the Plex webhook can post cross-site;
	// this is the same check for every other write, whatever its content type
	if (
		isCrossSiteWrite({
			method: event.request.method,
			pathname: event.url.pathname,
			origin: event.request.headers.get('origin'),
			secFetchSite: event.request.headers.get('sec-fetch-site'),
			urlOrigin: event.url.origin,
			isDev: dev
		})
	) {
		const message = `Cross-site ${event.request.method} requests are forbidden`;
		return event.request.headers.get('accept') === 'application/json'
			? json({ message }, { status: 403 })
			: text(message, { status: 403 });
	}
	const token = event.cookies.get(SESSION_COOKIE) ?? null;
	event.locals.user = null;
	event.locals.sessionId = null;
	if (token) {
		const { session, user, renewed } = validateSessionToken(token);
		if (session && user) {
			event.locals.user = user;
			event.locals.sessionId = session.id;
			if (renewed) setSessionCookie(event.cookies, token, session.expiresAt, event.url.protocol === 'https:');
		} else {
			event.cookies.delete(SESSION_COOKIE, { path: '/' });
		}
	}

	const p = event.url.pathname;
	const isPublic = PUBLIC_PATHS.some((x) => p === x || p.startsWith(`${x}/`)) || p.startsWith('/_app/');
	if (!isPublic && !event.locals.user) {
		if (p.startsWith('/api/') || p.startsWith('/media/')) {
			if (p.startsWith('/api/')) return json({ message: 'Not signed in' }, { status: 401 });
			error(401, 'Not signed in');
		}
		const target = userCount() === 0 ? '/setup' : `/login?next=${encodeURIComponent(p + event.url.search)}`;
		redirect(303, target);
	}

	const response = await resolve(event);
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('X-Frame-Options', 'SAMEORIGIN');
	response.headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
	// Served over HTTPS (ORIGIN is https://…): browsers should never fall back to plain HTTP
	if (event.url.protocol === 'https:') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000');
	}
	if (p.startsWith('/s/')) {
		// Shared lists stay out of search engines and never leak their address (the secret) to other sites
		response.headers.set('X-Robots-Tag', 'noindex, nofollow');
		response.headers.set('Referrer-Policy', 'no-referrer');
		// Pages are never cached; the image route sets its own
		if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
	}
	return response;
};
