import crypto from 'node:crypto';
import { rawDb } from '../db';
import { keys } from '../settings';
import { tmdbFind, tmdbSearchTitle, tmdbSeason, tmdbTvShow } from '../providers/tmdb';
import { cached } from '../providers/util';
import { createCategoryFromTemplate, listCategories } from './categories';
import { accountRow as lastfmAccountRow, resolveList, type ListCtx } from './lastfm/shared';
import { accountRow as listenbrainzAccountRow } from './listenbrainz/shared';
import { storePlays } from './lastfm/plays';
import { createItem } from './items';
import { reindexItem } from '../search/local';
import { addFromProvider, findExisting } from './provider-items';
import {
	cancelWatching,
	finishWatching,
	liveInfo,
	pauseWatching,
	recentlyWatched,
	resumeWatching,
	retimeWatching,
	startWatching,
	type LiveInfo
} from './watching';
import { episodeCode, validEpisode } from '$lib/episodes';
import { ALBUM_KINDS } from '$lib/kinds';
import { normTitle } from '$lib/import/sheet';

/*
 * Automatic "Watching now" check-ins from Plex webhooks (Plex Pass). Each person can have a secret
 * webhook address (/api/plex/webhook/<token>); Plex posts every event of the server it is set up on to
 * it. Only one person in the household needs to paste an address into Plex: an event is routed to the
 * person whose "Plex username" is the event's Plex account, but only when that person chose to receive
 * plays through the address's owner ("Plays come in through"); a name only ever claims plays at
 * addresses its person opted into. When nobody has that name and the address's owner hasn't set one,
 * the event is the owner's. What happens follows Plex: playing checks in, pausing
 * pauses, stopping cancels, and Plex's "scrobble" (about 90% watched) marks it watched.
 *
 * Songs are different: a "scrobble" of a track is one play in the listening history (see
 * addMusicPlay), and every other event of a track is ignored.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Events kept per person for "Recent from Plex" */
const KEEP_EVENTS = 10;
/** The same title's TMDB id is remembered this long, so pause and resume events never ask TMDB again */
const ID_TTL_MS = 30 * 86_400_000;
const MISS_TTL_MS = 3_600_000;

/** Something wrong with what the person asked for on the settings page (shown as is) */
export class PlexUserError extends Error {}

// --- The person's connection ----------------------------------------------------------------------

export interface PlexEventView {
	id: number;
	at: number;
	/** 'play', 'pause', 'resume', 'stop' or 'scrobble' */
	event: string;
	plexUser: string | null;
	title: string | null;
	result: string;
}

export interface PlexView {
	enabled: boolean;
	token: string | null;
	plexUsername: string | null;
	/** The household member whose webhook address their plays come in through (null: their own) */
	viaUserId: number | null;
	/** Songs played on Plex go into the listening history */
	musicPlays: boolean;
	/** Members with a webhook turned on, other than this person */
	viaOptions: { id: number; name: string }[];
	events: PlexEventView[];
}

export function plexView(userId: number): PlexView {
	const sqlite = rawDb();
	const hook = sqlite
		.prepare(
			'SELECT token, plex_username AS plexUsername, via_user_id AS viaUserId, music_plays AS musicPlays FROM plex_hooks WHERE user_id = ?'
		)
		.get(userId) as
		| { token: string | null; plexUsername: string | null; viaUserId: number | null; musicPlays: number }
		| undefined;
	const viaOptions = sqlite
		.prepare(
			`SELECT u.id, u.display_name AS name FROM plex_hooks h JOIN users u ON u.id = h.user_id
			 WHERE h.token IS NOT NULL AND h.user_id != ? ORDER BY u.display_name COLLATE NOCASE, u.id`
		)
		.all(userId) as { id: number; name: string }[];
	const events = sqlite
		.prepare(
			`SELECT id, at, event, plex_user AS plexUser, title, result FROM plex_events
			 WHERE user_id = ?
			   -- Song play, pause and stop events recorded before they were left out
			   AND NOT (event != 'scrobble' AND result = 'Ignored: not a movie or episode')
			 ORDER BY id DESC LIMIT ?`
		)
		.all(userId, KEEP_EVENTS) as PlexEventView[];
	return {
		enabled: !!hook?.token,
		token: hook?.token ?? null,
		plexUsername: hook?.plexUsername ?? null,
		viaUserId: hook?.viaUserId ?? null,
		musicPlays: hook ? !!hook.musicPlays : true,
		viaOptions,
		events
	};
}

/** Turns the webhook on (a new address if it was off, or when `renew` asks for one: the old stops working) */
export function enablePlex(userId: number, renew = false) {
	const sqlite = rawDb();
	const current = sqlite.prepare('SELECT token FROM plex_hooks WHERE user_id = ?').get(userId) as
		{ token: string | null } | undefined;
	if (current?.token && !renew) return current.token;
	const token = crypto.randomBytes(32).toString('base64url');
	sqlite
		.prepare(
			`INSERT INTO plex_hooks (user_id, token, created_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET token = excluded.token`
		)
		.run(userId, token, Date.now());
	return token;
}

/** Turns the webhook off; the Plex username stays */
export function disablePlex(userId: number) {
	rawDb().prepare('UPDATE plex_hooks SET token = NULL WHERE user_id = ?').run(userId);
}

/** Saves the Plex account name that is theirs (blank: none). Two people can't share one. */
export function setPlexUsername(userId: number, raw: string) {
	const name = raw.trim().slice(0, 100) || null;
	const sqlite = rawDb();
	if (name) {
		const taken = (
			sqlite
				.prepare(
					'SELECT user_id AS userId, plex_username AS name FROM plex_hooks WHERE plex_username IS NOT NULL'
				)
				.all() as { userId: number; name: string }[]
		).some((r) => r.userId !== userId && same(r.name, name));
		if (taken)
			throw new PlexUserError("That Plex username can't be used. Pick the exact name Plex shows for you.");
	}
	sqlite
		.prepare(
			`INSERT INTO plex_hooks (user_id, plex_username, created_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET plex_username = excluded.plex_username`
		)
		.run(userId, name, Date.now());
}

/** Chooses whose webhook address their plays come in through (null: their own). They need a webhook on. */
export function setPlexVia(userId: number, viaUserId: number | null) {
	const sqlite = rawDb();
	if (viaUserId !== null) {
		const ok =
			viaUserId !== userId &&
			sqlite.prepare('SELECT 1 FROM plex_hooks WHERE user_id = ? AND token IS NOT NULL').get(viaUserId);
		if (!ok) throw new PlexUserError("That person doesn't have a Plex webhook turned on.");
	}
	sqlite
		.prepare(
			`INSERT INTO plex_hooks (user_id, via_user_id, created_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET via_user_id = excluded.via_user_id`
		)
		.run(userId, viaUserId, Date.now());
}

/** Turns songs played on Plex going into the listening history on or off (on unless a person says otherwise) */
export function setMusicPlays(userId: number, on: boolean) {
	rawDb()
		.prepare(
			`INSERT INTO plex_hooks (user_id, music_plays, created_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET music_plays = excluded.music_plays`
		)
		.run(userId, on ? 1 : 0, Date.now());
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
	(a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

// --- Reading what Plex sends ---------------------------------------------------------------------

/**
 * The webhook's body: multipart/form-data with the JSON in a `payload` field (and maybe a `thumb`
 * picture, ignored), or plain JSON. null when it can't be read.
 */
export async function parsePlexBody(contentType: string | null, bytes: Uint8Array): Promise<unknown> {
	try {
		if (/multipart\/form-data|x-www-form-urlencoded/i.test(contentType ?? '')) {
			const form = await new Response(bytes as BodyInit, {
				headers: { 'content-type': contentType! }
			}).formData();
			const field = form.get('payload');
			if (field === null) return null;
			return JSON.parse(typeof field === 'string' ? field : await field.text());
		}
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return null;
	}
}

interface PlexEventData {
	event: string;
	accountTitle: string;
	serverUuid: string;
	type: string;
	title: string;
	year: number | null;
	ratingKey: string | null;
	showTitle: string;
	showRatingKey: string | null;
	season: number | null;
	episode: number | null;
	/** YYYY-MM-DD, when Plex says when the episode aired (date-based shows, specials, recordings) */
	airDate: string | null;
	/** ms */
	viewOffset: number | null;
	duration: number | null;
	tmdb: string | null;
	imdb: string | null;
	tvdb: string | null;
	/** A song's album, and its artist when that isn't the album's (compilations) */
	album: string;
	trackArtist: string;
	/** Seconds since the epoch: when Plex last saw it played (a song's scrobble is that moment) */
	lastViewedAt: number | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const num = (v: unknown) => {
	const n = typeof v === 'string' && v.trim() ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** What matters in a payload, whatever shape it has; null when it isn't an event at all */
export function normalizePlexPayload(raw: unknown): PlexEventData | null {
	const p = obj(raw);
	const event = str(p.event);
	if (!event) return null;
	const m = obj(p.Metadata);
	const guids: Record<string, string> = {};
	for (const g of Array.isArray(m.Guid) ? m.Guid : []) {
		const mt = /^(tmdb|imdb|tvdb):\/\/([\w-]+)$/.exec(str(obj(g).id));
		if (mt && !guids[mt[1]]) guids[mt[1]] = mt[2];
	}
	const duration = num(m.duration);
	const offset = num(m.viewOffset);
	const year = num(m.year);
	const aired = /^\d{4}-\d{2}-\d{2}/.exec(str(m.originallyAvailableAt))?.[0];
	const airDate =
		aired &&
		!Number.isNaN(Date.parse(`${aired}T00:00:00Z`)) &&
		new Date(`${aired}T00:00:00Z`).toISOString().startsWith(aired)
			? aired
			: null;
	return {
		event,
		accountTitle: str(obj(p.Account).title),
		serverUuid: str(obj(p.Server).uuid),
		type: str(m.type),
		title: str(m.title),
		year: year && year > 1800 && year < 3000 ? Math.trunc(year) : null,
		ratingKey: str(m.ratingKey) || null,
		showTitle: str(m.grandparentTitle),
		showRatingKey: str(m.grandparentRatingKey) || null,
		season: num(m.parentIndex),
		episode: num(m.index),
		airDate,
		viewOffset: offset !== null && offset >= 0 ? offset : null,
		duration: duration !== null && duration > 0 ? duration : null,
		tmdb: guids.tmdb ?? null,
		imdb: guids.imdb ?? null,
		tvdb: guids.tvdb ?? null,
		album: str(m.parentTitle),
		trackArtist: str(m.originalTitle),
		lastViewedAt: (() => {
			const t = num(m.lastViewedAt);
			return t !== null && t > 0 ? Math.trunc(t) : null;
		})()
	};
}

const HANDLED = new Set(['media.play', 'media.resume', 'media.pause', 'media.stop', 'media.scrobble']);

// --- Which person, and in what order -------------------------------------------------------------

function record(userId: number, d: PlexEventData, result: string, now: number) {
	// A song only counts once Plex says it was played (the scrobble): its play, pause and stop events are noise
	if (d.type === 'track' && d.event !== 'media.scrobble') return;
	const sqlite = rawDb();
	const title = d.type === 'episode' ? d.showTitle || d.title : d.title;
	const label =
		d.type === 'track'
			? [d.trackArtist || d.showTitle, d.title].filter(Boolean).join(' · ')
			: d.type === 'episode' && d.season !== null && d.episode !== null && validEpisode(d.season, d.episode)
				? `${title} · ${episodeCode(d.season, d.episode)}`
				: title;
	sqlite
		.prepare(
			'INSERT INTO plex_events (user_id, at, event, plex_user, title, result) VALUES (?, ?, ?, ?, ?, ?)'
		)
		.run(
			userId,
			now,
			d.event.replace(/^media\./, '').slice(0, 30),
			d.accountTitle.slice(0, 100) || null,
			label.slice(0, 200) || null,
			result.slice(0, 300)
		);
	sqlite
		.prepare(
			`DELETE FROM plex_events WHERE user_id = ? AND id NOT IN
			 (SELECT id FROM plex_events WHERE user_id = ? ORDER BY id DESC LIMIT ?)`
		)
		.run(userId, userId, KEEP_EVENTS);
}

/**
 * The person an event is for, or null (ignore it). The Plex account's person must be the address's owner
 * or have chosen the owner's address ("Plays come in through"): a webhook owner can't claim someone
 * else's plays by sending their name. An account nobody has claimed is the owner's, unless they set a
 * username of their own.
 */
function routeTo(ownerId: number, accountTitle: string) {
	const rows = rawDb()
		.prepare(
			`SELECT user_id AS userId, plex_username AS name, via_user_id AS via FROM plex_hooks
			 WHERE plex_username IS NOT NULL`
		)
		.all() as { userId: number; name: string; via: number | null }[];
	if (accountTitle) {
		const hit = rows.find((r) => same(r.name, accountTitle));
		if (hit) return hit.userId === ownerId || hit.via === ownerId ? hit.userId : null;
	}
	return rows.some((r) => r.userId === ownerId) ? null : ownerId;
}

const chains = new Map<number, Promise<unknown>>();

/** One event at a time per person, in the order they arrived (a play and a pause can arrive together) */
function inOrder(userId: number, job: () => Promise<void>) {
	const next = (chains.get(userId) ?? Promise.resolve()).then(job, job);
	chains.set(userId, next);
	void next.finally(() => {
		if (chains.get(userId) === next) chains.delete(userId);
	});
	return next;
}

export type PlexReceipt = { found: false } | { found: true; done: Promise<void> };

/**
 * An event arriving at a webhook address. `found: false` for an address that isn't (or no longer is)
 * anyone's. Otherwise the answer can go out at once: `done` settles when the event has been handled
 * (it never rejects).
 */
export function receivePlex(token: string, payload: unknown, now = Date.now()): PlexReceipt {
	if (!TOKEN_RE.test(token)) return { found: false };
	const owner = rawDb().prepare('SELECT user_id AS userId FROM plex_hooks WHERE token = ?').get(token) as
		{ userId: number } | undefined;
	if (!owner) return { found: false };
	const d = normalizePlexPayload(payload);
	// Other kinds of event (library, devices, ratings…) aren't ours
	if (!d || !HANDLED.has(d.event)) return { found: true, done: Promise.resolve() };
	let target: number | null;
	try {
		target = routeTo(owner.userId, d.accountTitle);
		if (target === null) {
			record(
				owner.userId,
				d,
				d.accountTitle
					? `Ignored: Plex user "${d.accountTitle}" isn't linked to this webhook`
					: 'Ignored: no Plex user in the event',
				now
			);
			return { found: true, done: Promise.resolve() };
		}
	} catch (e) {
		console.warn('[plex] could not route an event', e);
		return { found: true, done: Promise.resolve() };
	}
	const userId = target;
	return {
		found: true,
		done: inOrder(userId, async () => {
			let result: string;
			try {
				result = await handleEvent(userId, d, now);
			} catch (e) {
				console.warn('[plex] could not handle an event', e);
				result = `Failed: ${messageOf(e)}`;
			}
			try {
				record(userId, d, result, now);
			} catch (e) {
				console.warn('[plex] could not record an event', e);
			}
		})
	};
}

// --- Finding the title ----------------------------------------------------------------------------

/** No TMDB key: nothing can be found */
class NoTmdb extends Error {}

interface TmdbRef {
	kind: 'movie' | 'tv';
	id: string;
}

/**
 * A guide's edition title without what TMDB leaves out: a leading edition ("100th", "The 98th Annual",
 * "The 2026", with "Annual" and "Live" when they follow it) and a leading or trailing year ("2026",
 * "(2026)", "- 2026"). Only ordinals (1st, 2nd, 3rd, 4th…) and years from 1900 to 2099 count, and never
 * when nothing would be left, so "1923", "24", "9-1-1" and "The 100" come back as they were.
 */
export function cleanPlexTitle(title: string): string {
	const original = title.replace(/\s+/g, ' ').trim();
	const lead = /^(?:the\s+)?(?:\d{1,3}(?:st|nd|rd|th)|(?:19|20)\d{2})\s+(?:annual\s+)?(?:live\s+)?/i;
	const trail = /\s*(?:[-–—:|,]\s*)?(?:\((?:19|20)\d{2}\)|(?:19|20)\d{2})$/;
	let t = original;
	const afterLead = t.replace(lead, '').replace(/^[-–—:|,\s]+/, '');
	if (afterLead) t = afterLead;
	const afterTrail = t.replace(trail, '').replace(/[-–—:|,\s]+$/, '');
	if (afterTrail) t = afterTrail;
	return t;
}

/** The TMDB movie or show an event is about, remembered per Plex item. null: TMDB doesn't know it. */
async function resolveTitle(d: PlexEventData): Promise<TmdbRef | null> {
	const episode = d.type === 'episode';
	const find = async (): Promise<TmdbRef | null> => {
		if (!keys().tmdbKey) throw new NoTmdb();
		const kind = episode ? 'tv' : 'movie';
		let failure: unknown = null;
		const attempt = async (fn: () => Promise<number | null | undefined>) => {
			try {
				const id = await fn();
				return id ? ({ kind, id: String(id) } as TmdbRef) : null;
			} catch (e) {
				failure = e;
				return null;
			}
		};
		if (!episode && d.tmdb) return { kind, id: d.tmdb };
		// For an episode the ids are the episode's, so they lead to its show
		for (const [source, value] of [
			['imdb_id', d.imdb],
			['tvdb_id', d.tvdb]
		] as const) {
			if (!value || (!episode && source === 'tvdb_id')) continue;
			const hit = await attempt(async () => {
				const f = await tmdbFind(source, value);
				return episode ? f.episodeShows[0] : f.movies[0];
			});
			if (hit) return hit;
		}
		const name = episode ? d.showTitle : d.title;
		const search = (title: string) => attempt(() => tmdbSearchTitle(kind, title, episode ? null : d.year));
		const hit = await search(name);
		if (hit) return hit;
		// A guide's edition title ("100th Macy's Thanksgiving Day Parade") is the show's name with more
		const cleaned = cleanPlexTitle(name);
		const retry = cleaned !== name ? await search(cleaned) : null;
		if (retry) return retry;
		if (failure) throw failure;
		return null;
	};
	const key = episode ? d.showRatingKey : d.ratingKey;
	if (!key) return find();
	return cached<TmdbRef | null>(
		`plex:title:${d.serverUuid}:${episode ? 'tv' : 'movie'}:${key}`,
		(v) => (v ? ID_TTL_MS : MISS_TTL_MS),
		find
	);
}

/** The person's list for movies or shows to add to: the one with the most items, or a new one */
function listFor(userId: number, kind: 'movie' | 'tv') {
	const own = listCategories(userId)
		.filter((c) => c.access === 'owner' && c.providerKinds.includes(`tmdb:${kind}`))
		.sort((a, b) => b.itemCount - a.itemCount);
	return own[0] ?? createCategoryFromTemplate(userId, kind === 'movie' ? 'movies' : 'tv-shows');
}

const messageOf = (e: unknown) => {
	const body = (e as { body?: { message?: unknown } })?.body?.message;
	return typeof body === 'string' ? body : e instanceof Error ? e.message : 'Something went wrong';
};

// --- Doing it -------------------------------------------------------------------------------------

/** At most this many seasons are fetched to look for an air date */
const MAX_DATE_SEASONS = 4;

/**
 * The one episode of the show that aired on `date` (YYYY-MM-DD): looked for in the seasons that started
 * that year or the year before (a season can run past New Year) and in "Specials" (season 0), through
 * TMDB's saved show and season lists. null when none or several aired that day, or TMDB can't say.
 */
async function episodeOnDate(
	tmdbId: string,
	date: string
): Promise<{ season: number; episode: number } | null> {
	try {
		const year = Number(date.slice(0, 4));
		const show = await tmdbTvShow(tmdbId);
		const seasons = (show.seasons ?? [])
			.filter((s) => {
				if (s.season_number === 0) return true;
				const y = Number((s.air_date ?? '').slice(0, 4));
				return y === year || y === year - 1;
			})
			.slice(0, MAX_DATE_SEASONS);
		const found: { season: number; episode: number }[] = [];
		// Every candidate season is needed (a date must match exactly one episode), so fetch them together
		const fetched = await Promise.all(seasons.map((s) => tmdbSeason(tmdbId, s.season_number)));
		for (const [i, s] of seasons.entries()) {
			for (const e of fetched[i].episodes ?? []) {
				const season = e.season_number ?? s.season_number;
				if (
					e.air_date === date &&
					typeof e.episode_number === 'number' &&
					validEpisode(season, e.episode_number)
				)
					found.push({ season, episode: e.episode_number });
			}
		}
		return found.length === 1 ? found[0] : null;
	} catch {
		return null;
	}
}

/**
 * Where a person's songs go: the list their ListenBrainz account puts albums in, else their last.fm
 * one's, else their own list for albums (the biggest one, or a new Music list), the way a movie
 * finds its list. A connected account whose list is gone is passed over rather than failing.
 */
function musicListFor(userId: number): ListCtx {
	for (const a of [listenbrainzAccountRow(userId), lastfmAccountRow(userId)]) {
		if (!a) continue;
		const { ctx } = resolveList(a);
		if (ctx) return ctx;
	}
	const own = listCategories(userId)
		.filter((c) => c.access === 'owner' && c.providerKinds.some((k) => ALBUM_KINDS.includes(k)))
		.sort(
			(a, b) =>
				Number(b.providerKinds.includes('lastfm:album')) - Number(a.providerKinds.includes('lastfm:album')) ||
				b.itemCount - a.itemCount
		);
	const list = own[0] ?? createCategoryFromTemplate(userId, 'albums');
	return { categoryId: list.id, ownerId: userId, name: list.name, statuses: list.statuses };
}

/**
 * One song Plex says was played (its "scrobble") into the listening history, like a ListenBrainz
 * listen: same writer, source 'plex'. The artist is the song's own (Plex's originalTitle, set when it
 * differs from the album's), as Spotify and the other services report it, so a listen they also
 * report within two minutes is recognised as the same one; without it, the album artist. No picture:
 * Plex's are addresses on the person's own server.
 */
function addMusicPlay(userId: number, d: PlexEventData, now: number): string {
	if (d.event !== 'media.scrobble') return 'Ignored: not a movie or episode';
	if (rawDb().prepare('SELECT 1 FROM plex_hooks WHERE user_id = ? AND music_plays = 0').get(userId))
		return 'Ignored: music plays are turned off';
	const artist = d.trackArtist || d.showTitle;
	if (!artist || !d.album || !d.title) return 'Ignored: no artist, album or title in the event';
	const ctx = musicListFor(userId);
	const { inserted } = rawDb().transaction(() =>
		storePlays(
			userId,
			[
				{
					uts: d.lastViewedAt ?? Math.floor(now / 1000),
					artist,
					artistMbid: null,
					album: d.album,
					albumMbid: null,
					track: d.title,
					imageUrl: null
				}
			],
			{ source: 'plex', username: null, ctx }
		)
	)();
	return inserted ? `Added to ${ctx.name}` : 'Already counted';
}

async function handleEvent(userId: number, d: PlexEventData, now: number): Promise<string> {
	if (d.type === 'track') return addMusicPlay(userId, d, now);
	if (d.type !== 'movie' && d.type !== 'episode') return 'Ignored: not a movie or episode';
	let pick: { season: number; episode: number } | null =
		d.type === 'episode' && d.season !== null && d.episode !== null && validEpisode(d.season, d.episode)
			? { season: d.season, episode: d.episode }
			: null;

	let ref: TmdbRef | null;
	try {
		ref = await resolveTitle(d);
	} catch (e) {
		if (e instanceof NoTmdb) return "Ignored: TMDB isn't set up";
		return "Ignored: couldn't reach TMDB";
	}
	const name = d.type === 'episode' ? d.showTitle || d.title : d.title;
	if (!ref) {
		if (!name) return 'Ignored: no title in the event';
		return unmatched(userId, d, now, name, pick);
	}

	// Plex sent no season and episode (date-based shows, specials, recordings): the episode that aired on
	// the date it gives, else the show itself with no episode
	const unnumbered = d.type === 'episode' && !pick;
	if (unnumbered && d.airDate && ref.kind === 'tv') pick = await episodeOnDate(ref.id, d.airDate);
	const result = await act(userId, d, now, ref, pick, unnumbered && !pick);
	if (!unnumbered || /^(Ignored|Failed|Couldn't)/.test(result)) return result;
	if (pick) return `${result}: ${episodeCode(pick.season, pick.episode)} (matched by air date)`;
	return `${result.replace(/checked in$/i, (m) => `${m} to the show`)} (Plex sent no episode number)`;
}

const NOT_FOUND = '(not found on TMDB)';

/**
 * What TMDB doesn't know is kept by name, so nothing a person watches is dropped: an item of that name
 * in their own list, else a new plain one (no source), checked in to as the movie or the whole show.
 */
async function unmatched(
	userId: number,
	d: PlexEventData,
	now: number,
	name: string,
	pick: { season: number; episode: number } | null
): Promise<string> {
	const kind = d.type === 'episode' ? 'tv' : 'movie';
	const cleaned = cleanPlexTitle(name);
	const plain: Plain = { kind, names: [name, cleaned], title: cleaned || name };
	const result = await act(userId, d, now, null, null, kind === 'tv', plain);
	if (/^(Ignored|Failed|Couldn't)/.test(result)) return result;
	const whole = kind === 'tv' ? ' to the show' : '';
	let out = result.replace(
		/^Added to (.+) and (checked in|marked watched)$/,
		(_, list: string, what: string) =>
			`Added to ${list} ${NOT_FOUND} and ${what}${what === 'checked in' ? whole : ''}`
	);
	if (out === result)
		out = result === 'Checked in' ? `Checked in${whole} ${NOT_FOUND}` : `${result} ${NOT_FOUND}`;
	// Plex's episode number is no use without TMDB's episode list
	return pick
		? `${out} (Plex sent ${episodeCode(pick.season, pick.episode)}, which isn't tracked without TMDB)`
		: out;
}

/** What a title kept by name is called and where it belongs */
interface Plain {
	kind: 'movie' | 'tv';
	/** The names it may already be kept under: Plex's, and the cleaned one */
	names: string[];
	/** The name for a new item */
	title: string;
}

/** The person's own item of that name in a list for movies or shows (a plain one, or from TMDB) */
function findPlain(userId: number, plain: Plain): number | null {
	const lists = listCategories(userId)
		.filter((c) => c.access === 'owner' && c.providerKinds.includes(`tmdb:${plain.kind}`))
		.map((c) => c.id);
	if (!lists.length) return null;
	const wanted = new Set(plain.names.map(normTitle).filter(Boolean));
	const rows = rawDb()
		.prepare(
			`SELECT id, title, provider, provider_kind AS providerKind FROM items
			 WHERE user_id = ? AND category_id IN (${lists.map(() => '?').join(',')}) ORDER BY id`
		)
		.all(userId, ...lists) as {
		id: number;
		title: string;
		provider: string | null;
		providerKind: string | null;
	}[];
	const hit = rows.find(
		(r) =>
			wanted.has(normTitle(r.title)) &&
			(!r.provider || (r.provider === 'tmdb' && r.providerKind === plain.kind))
	);
	return hit?.id ?? null;
}

async function act(
	userId: number,
	d: PlexEventData,
	now: number,
	ref: TmdbRef | null,
	pick: { season: number; episode: number } | null,
	wholeShow: boolean,
	plain: Plain | null = null
): Promise<string> {
	const itemId = ref
		? findExisting(userId, 'tmdb', ref.kind, ref.id)
		: plain
			? findPlain(userId, plain)
			: null;
	const live = await liveInfo(userId, now);
	const matching =
		live &&
		itemId !== null &&
		live.itemId === itemId &&
		live.season === (pick?.season ?? null) &&
		live.episode === (pick?.episode ?? null)
			? live
			: null;
	const length = { durationMs: d.duration, elapsedMs: d.viewOffset ?? 0 };

	switch (d.event) {
		case 'media.pause':
			if (matching?.source !== 'plex') return 'Ignored: no check-in from Plex for this';
			if (matching.pausedAt !== null) return 'Already paused';
			await pauseWatching(userId, matching.id, now);
			return 'Paused';

		case 'media.stop':
			if (matching?.source !== 'plex') return 'Ignored: no check-in from Plex for this';
			cancelWatching(userId, matching.id, now);
			return 'Stopped: check-in cancelled';

		case 'media.scrobble': {
			if (matching) {
				return (await finishWatching(userId, matching.id, now))
					? 'Marked watched'
					: "Couldn't mark it watched";
			}
			if (itemId !== null && recentlyWatched(userId, itemId, pick, now)) return 'Already marked watched';
			const started = await checkIn(userId, ref, itemId, pick, wholeShow, live, length, now, plain);
			if (!started.id) return started.result;
			const done = await finishWatching(userId, started.id, now);
			return done
				? `${started.added ? `Added to ${started.added} and marked` : 'Marked'} watched`
				: "Couldn't mark it watched";
		}

		default: {
			// media.play and media.resume
			if (matching) {
				let result = 'Already checked in';
				if (matching.pausedAt !== null) {
					resumeWatching(userId, matching.id, now);
					result = 'Resumed';
				}
				if (d.viewOffset !== null || d.duration !== null) retimeWatching(userId, matching.id, length, now);
				return result;
			}
			// Pausing or seeking in the credits after the scrobble isn't a second viewing (a rewatch starts early)
			if (
				itemId !== null &&
				d.viewOffset !== null &&
				d.duration !== null &&
				d.viewOffset >= 0.85 * d.duration &&
				recentlyWatched(userId, itemId, pick, now)
			)
				return 'Already marked watched';
			const started = await checkIn(userId, ref, itemId, pick, wholeShow, live, length, now, plain);
			return started.id
				? started.added
					? `Added to ${started.added} and checked in`
					: 'Checked in'
				: started.result;
		}
	}
}

/** Checks in to the title, adding it to the person's list when they don't have it yet */
async function checkIn(
	userId: number,
	ref: TmdbRef | null,
	itemId: number | null,
	pick: { season: number; episode: number } | null,
	wholeShow: boolean,
	live: LiveInfo | null,
	length: { durationMs: number | null; elapsedMs: number },
	now: number,
	plain: Plain | null
): Promise<{ id: number | null; added: string | null; result: string }> {
	let added: string | null = null;
	if (itemId === null) {
		let list;
		try {
			const kind = ref?.kind ?? plain?.kind;
			if (!kind) throw new Error('Nothing to add');
			list = listFor(userId, kind);
			if (ref) {
				const r = await addFromProvider(userId, {
					provider: 'tmdb',
					kind: ref.kind,
					id: ref.id,
					categoryId: list.id,
					status: null,
					rating: null,
					logDate: null
				});
				itemId = r.id;
				added = r.created ? list.name : null;
			} else {
				const item = createItem(userId, {
					categoryId: list.id,
					title: plain!.title,
					status: list.statuses[0]?.key ?? null
				});
				itemId = item.id;
				reindexItem(item.id);
				added = list.name;
			}
		} catch (e) {
			return { id: null, added: null, result: `Couldn't add it to your lists: ${messageOf(e)}` };
		}
	}
	try {
		// What Plex plays now wins: a check-in from Plex that is still open wasn't finished (Plex would have
		// scrobbled it), one made by hand is marked watched
		const replace = live ? (live.source === 'plex' ? 'cancel' : 'finish') : undefined;
		const c = await startWatching(
			userId,
			itemId,
			pick,
			{ replace, source: 'plex', length, wholeShow, unlinked: ref ? undefined : plain?.kind },
			now
		);
		return { id: c.id, added, result: '' };
	} catch (e) {
		return { id: null, added, result: `Couldn't check in: ${messageOf(e)}` };
	}
}
