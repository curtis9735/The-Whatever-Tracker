import { userAgent } from '../settings';
import type { Scrobble } from './lastfm';
import { createLimiter, ProviderError, withTimeout, type ProviderErrorCode } from './util';

// ListenBrainz (listenbrainz.org, by MetaBrainz): a user's public listens need no token. Their rate
// limit is about 30 requests per 10 seconds; a 429 says when to come back in X-RateLimit-Reset-In.
const API = 'https://api.listenbrainz.org/1';
const CAA = 'https://coverartarchive.org/release';
export const LB_PAGE = 1000;
let limiter = createLimiter(400);

/** Changes the spacing between calls (tests use 0) */
export function setListenbrainzMinInterval(ms: number) {
	limiter = createLimiter(ms);
}

/** A failed ListenBrainz call. `retryAfterMs` is how long it asked to wait, when it said. */
export class ListenbrainzError extends ProviderError {
	constructor(
		message: string,
		status: number,
		code: ProviderErrorCode,
		public retryAfterMs: number | null = null
	) {
		super(message, status, code);
	}
}

function httpError(res: Response): ListenbrainzError {
	const status = res.status;
	if (status === 404) return new ListenbrainzError('ListenBrainz: user not found', 404, 'notfound');
	if (status === 429) {
		const secs = Number(res.headers.get('X-RateLimit-Reset-In'));
		const wait = Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) * 1000 : null;
		return new ListenbrainzError('ListenBrainz is rate limiting requests', 503, 'rate', wait);
	}
	if (status >= 500) return new ListenbrainzError('ListenBrainz could not be reached', 502, 'unreachable');
	return new ListenbrainzError(`ListenBrainz returned HTTP ${status}`, 502, 'other');
}

async function lbGet(
	path: string,
	params: Record<string, string | number | undefined>,
	signal?: AbortSignal
) {
	const url = new URL(`${API}${path}`);
	for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
	return limiter(async () => {
		let res: Response;
		let text: string;
		try {
			res = await fetch(url, {
				headers: { 'User-Agent': userAgent(), Accept: 'application/json' },
				signal: withTimeout(signal, 15000)
			});
			text = await res.text();
		} catch (e) {
			if (signal?.aborted) throw e; // the caller giving up is not an outage
			throw new ListenbrainzError('ListenBrainz could not be reached', 502, 'unreachable');
		}
		if (!res.ok) throw httpError(res);
		try {
			return JSON.parse(text) as unknown;
		} catch {
			throw new ListenbrainzError('ListenBrainz sent something unreadable', 502, 'unreachable');
		}
	}, signal);
}

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown): Record<string, unknown> =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mbidOf = (v: unknown): string | null => (MBID.test(s(v)) ? s(v).toLowerCase() : null);

const firstMbid = (v: unknown): string | null => (Array.isArray(v) ? mbidOf(v[0]) : null);

/** One listen of the API's reply as the Scrobble the play pipeline takes; null when it lacks a time or names */
export function listenToScrobble(listen: unknown): Scrobble | null {
	const l = obj(listen);
	const uts = Number(l.listened_at);
	if (!Number.isFinite(uts) || uts <= 0) return null;
	const meta = obj(l.track_metadata);
	const info = obj(meta.additional_info);
	const mapping = obj(meta.mbid_mapping);
	const artist = s(meta.artist_name);
	const track = s(meta.track_name);
	if (!artist || !track) return null;
	const art = mbidOf(mapping.caa_release_mbid);
	return {
		uts: Math.floor(uts),
		artist,
		artistMbid: firstMbid(mapping.artist_mbids) ?? firstMbid(info.artist_mbids),
		album: s(meta.release_name),
		albumMbid: mbidOf(mapping.release_mbid) ?? mbidOf(info.release_mbid),
		track,
		imageUrl: art ? `${CAA}/${art}/front-250` : null
	};
}

export interface ListensPage {
	/** Newest first */
	plays: Scrobble[];
	/** Listens the API returned (some may be unusable and left out of `plays`) */
	returned: number;
	/** The oldest and newest listened_at of everything returned, usable or not; null when it returned none */
	oldest: number | null;
	newest: number | null;
}

/**
 * One page of a user's listens, newest first: at most 1000, older than `maxTs` (exclusive); none means
 * the latest. `minTs` (newer than it) is there for completeness, but it pages from the OLD end and
 * ignores max_ts, so the sync reads with max_ts only and stops at its floor itself.
 */
export async function getListens(
	username: string,
	opts: { maxTs?: number; minTs?: number; count?: number } = {},
	signal?: AbortSignal
): Promise<ListensPage> {
	const json = obj(
		await lbGet(
			`/user/${encodeURIComponent(username)}/listens`,
			{ count: opts.count ?? LB_PAGE, max_ts: opts.maxTs, min_ts: opts.minTs },
			signal
		)
	);
	const raw = obj(json.payload).listens;
	const list = Array.isArray(raw) ? raw : [];
	const plays: Scrobble[] = [];
	let oldest: number | null = null;
	let newest: number | null = null;
	for (const l of list) {
		const at = Math.floor(Number(obj(l).listened_at));
		if (Number.isFinite(at) && at > 0) {
			oldest = oldest === null ? at : Math.min(oldest, at);
			newest = newest === null ? at : Math.max(newest, at);
		}
		const p = listenToScrobble(l);
		if (p) plays.push(p);
	}
	return { plays, returned: list.length, oldest, newest };
}

/** Whether the user exists on ListenBrainz (a 404 is a notfound error) */
export async function userExists(username: string, signal?: AbortSignal): Promise<void> {
	await getListens(username, { count: 1 }, signal);
}
