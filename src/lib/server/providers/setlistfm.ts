import { keys } from '../settings';
import type { SetlistEvent } from '$lib/types';
import { cached, createLimiter, fetchOk, ProviderError, withTimeout } from './util';

// setlist.fm: free key. Its documented limit is 2 requests/second, but in practice requests
// 0.7 s apart already get "429 Too Many Requests", so keep them a full second apart.
// Used from "Log a concert" rather than the global search.
const API = 'https://api.setlist.fm/rest/1.0';
const DAY = 86_400_000;
const limiter = createLimiter(1100);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function setlistfmEnabled() {
	return !!keys().setlistfmKey;
}

function headers() {
	return { 'x-api-key': keys().setlistfmKey, Accept: 'application/json', 'Accept-Language': 'en' };
}

/** One rate-limited request, retried once if setlist.fm says we're going too fast. */
async function setlistGet(url: string | URL, signal?: AbortSignal): Promise<Response> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await limiter(
				() => fetchOk(url, { headers: headers(), signal: withTimeout(signal, 10000), label: 'setlist.fm' }),
				signal
			);
		} catch (e) {
			if (attempt === 0 && e instanceof ProviderError && e.code === 'rate') {
				await sleep(2000);
				continue;
			}
			throw e;
		}
	}
}

/** Uncached artist lookup (Radiohead) to check the key. */
export async function testSetlistfm(signal?: AbortSignal) {
	await setlistGet(`${API}/artist/a74b1b7f-71a5-4011-9441-d0b5e4122711`, signal);
}

interface RawSetlist {
	id: string;
	eventDate: string; // dd-MM-yyyy
	url?: string;
	artist: { mbid: string; name: string };
	venue?: {
		id?: string;
		name?: string;
		city?: { name?: string; stateCode?: string; country?: { code?: string; name?: string } };
	};
	tour?: { name?: string };
	sets?: {
		set?: {
			name?: string;
			encore?: number;
			song?: { name: string; info?: string; cover?: { name: string } }[];
		}[];
	};
}

const STATE_ABBREVIATIONS = new Set(['US', 'CA', 'AU']);

export function normalizeSetlist(s: RawSetlist): SetlistEvent {
	const [d, m, y] = s.eventDate.split('-');
	const city = s.venue?.city;
	const songs: SetlistEvent['songs'] = [];
	for (const set of s.sets?.set ?? []) {
		const label = set.encore ? (set.encore > 1 ? `Encore ${set.encore}` : 'Encore') : set.name;
		for (const song of set.song ?? []) {
			if (!song.name) continue;
			songs.push({ name: song.name, set: label || undefined, info: song.info, cover: song.cover?.name });
		}
	}
	// "Indianapolis, IN" reads naturally; setlist.fm's codes elsewhere ("Munich, 02") don't
	const state = STATE_ABBREVIATIONS.has(city?.country?.code ?? '') ? city?.stateCode : undefined;
	return {
		id: s.id,
		date: `${y}-${m}-${d}`,
		artist: s.artist.name,
		venue: s.venue?.name ?? '',
		venueId: s.venue?.id || undefined,
		artistMbid: s.artist.mbid || undefined,
		city: [city?.name, state].filter(Boolean).join(', '),
		country: city?.country?.name ?? '',
		tour: s.tour?.name,
		url: s.url,
		songs
	};
}

export interface SetlistQuery {
	/** Artist from MusicBrainz (exact), or a name for artists added by hand (setlist.fm matches it loosely) */
	artist: { mbid: string } | { name: string };
	date?: string; // YYYY-MM-DD
	year?: string;
	city?: string;
	venue?: string;
	page?: number;
}

export function setlistSearchUrl(q: SetlistQuery) {
	const url = new URL(`${API}/search/setlists`);
	if ('mbid' in q.artist) {
		if (!/^[0-9a-f-]{36}$/.test(q.artist.mbid)) throw new ProviderError('Unknown artist', 400);
		url.searchParams.set('artistMbid', q.artist.mbid);
	} else {
		const name = q.artist.name.trim();
		if (!name) throw new ProviderError('Unknown artist', 400);
		url.searchParams.set('artistName', name.slice(0, 200));
	}
	if (q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date)) {
		const [y, m, d] = q.date.split('-');
		url.searchParams.set('date', `${d}-${m}-${y}`);
	} else if (q.year && /^\d{4}$/.test(q.year)) {
		url.searchParams.set('year', q.year);
	}
	if (q.city?.trim()) url.searchParams.set('cityName', q.city.trim().slice(0, 100));
	if (q.venue?.trim()) url.searchParams.set('venueName', q.venue.trim().slice(0, 100));
	url.searchParams.set('p', String(q.page ?? 1));
	return url;
}

export async function searchSetlists(
	q: SetlistQuery,
	signal?: AbortSignal
): Promise<{ events: SetlistEvent[]; total: number }> {
	const url = setlistSearchUrl(q);
	// Setlists appear on setlist.fm in the days after a show, so "nothing yet" (or a show
	// without its songs yet) is only cached briefly
	const ttl = (r: { total: number; events: SetlistEvent[] }) =>
		r.total > 0 && r.events.every((e) => e.songs.length) ? DAY : 10 * 60_000;
	return cached(`setlistfm:${url.search}`, ttl, async () => {
		let res: Response;
		try {
			res = await setlistGet(url, signal);
		} catch (e) {
			// setlist.fm answers "no matches" with a 404
			if (e instanceof ProviderError && e.code === 'notfound') return { events: [], total: 0 };
			throw e;
		}
		const json = (await res.json()) as { setlist?: RawSetlist[]; total?: number };
		return { events: (json.setlist ?? []).map(normalizeSetlist), total: json.total ?? 0 };
	});
}

/** The current version of one setlist (fans keep editing them after the show). Not cached. */
export async function fetchSetlist(id: string, signal?: AbortSignal): Promise<SetlistEvent> {
	if (!/^[0-9a-f]{4,12}$/i.test(id)) throw new ProviderError('Unknown setlist', 400);
	const res = await setlistGet(`${API}/setlist/${id}`, signal);
	return normalizeSetlist((await res.json()) as RawSetlist);
}

/** Where and when to look for everyone who played */
export interface NightQuery {
	date: string; // YYYY-MM-DD
	venueId?: string;
	venue: string;
	/** May end in a state ("Indianapolis, IN"); empty when unknown */
	city?: string;
}

/** A festival can fill many pages; this many is plenty */
export const NIGHT_PAGE_CAP = 5;

/** A venue or artist name without accents, case, punctuation or a leading "The", for comparing */
export function plainName(name: string) {
	const plain = name
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/['’]/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.replace(/^the /, '');
	// Names made only of symbols ("!!!") still need to differ from each other
	return plain || name.trim().toLowerCase();
}

function cityParts(city: string) {
	const [name, state] = city.split(',');
	return { name: name.trim() ? plainName(name) : '', state: state?.trim().toLowerCase() ?? '' };
}

/** setlist.fm matches venue names loosely, so check each event really is the same place and day */
export function sameVenue(q: NightQuery, e: SetlistEvent) {
	if (e.date !== q.date) return false;
	if (q.venueId && e.venueId) return q.venueId === e.venueId;
	if (!q.venue.trim() || plainName(q.venue) !== plainName(e.venue)) return false;
	const a = cityParts(q.city ?? '');
	const b = cityParts(e.city);
	if (!a.name) return true;
	return a.name === b.name && (!a.state || !b.state || a.state === b.state);
}

export function nightSearchUrl(q: NightQuery, page = 1) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date)) throw new ProviderError('Unknown date', 400);
	const url = new URL(`${API}/search/setlists`);
	const [y, m, d] = q.date.split('-');
	url.searchParams.set('date', [d, m, y].join('-'));
	if (q.venueId) {
		url.searchParams.set('venueId', q.venueId);
	} else {
		if (!q.venue.trim()) throw new ProviderError('Unknown venue', 400);
		url.searchParams.set('venueName', q.venue.trim().slice(0, 100));
		const city = q.city?.split(',')[0].trim();
		if (city) url.searchParams.set('cityName', city.slice(0, 100));
	}
	url.searchParams.set('p', String(page));
	return url;
}

/** Every setlist from one venue on one day. `capped` when there were more pages than we read. */
export async function searchNight(
	q: NightQuery,
	signal?: AbortSignal
): Promise<{ events: SetlistEvent[]; capped: boolean }> {
	const key = 'setlistfm:night:' + JSON.stringify([q.date, q.venueId ?? '', q.venue, q.city ?? '']);
	// As above: openers are often added days later, so an incomplete answer is kept only briefly
	const ttl = (r: { events: SetlistEvent[] }) =>
		r.events.length && r.events.every((e) => e.songs.length) ? DAY : 10 * 60_000;
	return cached(key, ttl, async () => {
		const found = new Map<string, SetlistEvent>();
		let capped = false;
		for (let page = 1; page <= NIGHT_PAGE_CAP; page++) {
			let res: Response;
			try {
				res = await setlistGet(nightSearchUrl(q, page), signal);
			} catch (e) {
				if (e instanceof ProviderError && e.code === 'notfound') break;
				throw e;
			}
			const json = (await res.json()) as { setlist?: RawSetlist[]; total?: number; itemsPerPage?: number };
			const list = json.setlist ?? [];
			for (const e of list.map(normalizeSetlist)) if (sameVenue(q, e)) found.set(e.id, e);
			if (!list.length || page * (json.itemsPerPage || 20) >= (json.total ?? 0)) break;
			capped = page === NIGHT_PAGE_CAP;
		}
		return { events: [...found.values()], capped };
	});
}
