// Trakt's data export (Settings → Data → Export): a ZIP of JSON files that mirror Trakt's API answers.
// File names aren't dependable, so each entry is recognised by the fields it has:
//   history    { watched_at, type: movie|episode, movie | episode + show }
//   watched    { plays, last_watched_at, movie }  /  { plays, show, seasons: [{ number, episodes: [...] }] }
//   ratings    { rated_at, rating (1-10), type, movie | show | season | episode }
//   watchlist  { listed_at, type, movie | show }   (told apart from custom lists by the file name)
//   comments   { comment: { comment, ... }, type, movie | show }

import { localDay } from '../services/items';
import { getProvider } from '../providers/registry';
import { tmdbFind } from '../providers/tmdb';
import { normTitle } from '$lib/import/sheet';
import { validEpisode } from '$lib/episodes';
import { toStored } from '$lib/ratings';
import { baseName, type InputFile } from './zip';
import { findByTitle, mapLimited, patiently, tmdbReady, type Progress } from './matching';
import { mergeSameRef } from './letterboxd';
import type { Plan, PlanItem } from './plan';
import { ImportError } from './yamtrack';

export interface TraktIds {
	tmdb?: number;
	imdb?: string;
	tvdb?: number;
	trakt?: number;
	slug?: string;
}

export interface TraktTitle {
	kind: 'movie' | 'tv';
	title: string;
	year: number | null;
	ids: TraktIds;
	/** YYYY-MM-DD, one per watch */
	watches: string[];
	episodes: { season: number; episode: number; date: string | null }[];
	rating: number | null;
	/** The day it was rated (rated_at) */
	ratedAt: string | null;
	watchlist: boolean;
	/** Plays recorded without any dates (the "watched" export of a movie with no history entry) */
	undated: boolean;
	comments: string[];
}

export interface TraktParsed {
	titles: TraktTitle[];
	/** JSON files that had entries this importer reads / entries recognised, for the preview note */
	files: number;
	entries: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => {
	const n = typeof v === 'number' ? v : Number(v);
	return Number.isFinite(n) ? n : null;
};

/** Every entry in a parsed JSON file: a top-level array, one entry, or entries inside an object's arrays */
function entriesOf(json: unknown, depth = 0): Obj[] {
	if (Array.isArray(json)) return json.filter(isObj);
	if (!isObj(json)) return [];
	if (isEntry(json)) return [json];
	if (depth > 0) return [];
	return Object.values(json).flatMap((v) => (Array.isArray(v) ? entriesOf(v, 1) : []));
}

const isEntry = (o: Obj) => isObj(o.movie) || isObj(o.show) || isObj(o.episode);

function idsOf(o: unknown): TraktIds {
	const ids = isObj(o) && isObj(o.ids) ? o.ids : {};
	return {
		tmdb: num(ids.tmdb) ?? undefined,
		imdb: str(ids.imdb) || undefined,
		tvdb: num(ids.tvdb) ?? undefined,
		trakt: num(ids.trakt) ?? undefined,
		slug: str(ids.slug) || undefined
	};
}

/** A watch time in the server's time zone, as a day */
function dayOf(v: unknown): string | null {
	const s = str(v);
	if (!s) return null;
	const t = Date.parse(s);
	if (Number.isNaN(t)) return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
	return localDay(t);
}

const idStrings = (kind: string, ids: TraktIds) =>
	[
		ids.tmdb ? `${kind}:tmdb:${ids.tmdb}` : '',
		ids.imdb ? `${kind}:imdb:${ids.imdb}` : '',
		ids.trakt ? `${kind}:trakt:${ids.trakt}` : '',
		ids.slug ? `${kind}:slug:${ids.slug}` : ''
	].filter(Boolean);

/** Pure: reads the export's JSON files into movies and shows with their watches, rating and shelf */
export function parseTrakt(files: InputFile[]): TraktParsed {
	const byId = new Map<string, TraktTitle>();
	const titles: TraktTitle[] = [];
	let entries = 0;
	let usedFiles = 0;

	const title = (kind: 'movie' | 'tv', o: unknown): TraktTitle | null => {
		if (!isObj(o)) return null;
		const name = str(o.title);
		const ids = idsOf(o);
		const keys = idStrings(kind, ids);
		const year = num(o.year);
		if (!name && !keys.length) return null;
		let t: TraktTitle | undefined;
		for (const k of keys) {
			t = byId.get(k);
			if (t) break;
		}
		// Without any id, the name and year identify it
		const nameKey = `${kind}:name:${normTitle(name)}|${year ?? ''}`;
		if (!t && !keys.length) t = byId.get(nameKey);
		if (!t) {
			t = {
				kind,
				title: name || 'Untitled',
				year: year && year > 1800 ? year : null,
				ids: {},
				watches: [],
				episodes: [],
				rating: null,
				ratedAt: null,
				watchlist: false,
				undated: false,
				comments: []
			};
			titles.push(t);
			byId.set(nameKey, t);
		}
		// Merge ids seen in different files
		t.ids = {
			tmdb: t.ids.tmdb ?? ids.tmdb,
			imdb: t.ids.imdb ?? ids.imdb,
			tvdb: t.ids.tvdb ?? ids.tvdb,
			trakt: t.ids.trakt ?? ids.trakt,
			slug: t.ids.slug ?? ids.slug
		};
		for (const k of idStrings(kind, t.ids)) byId.set(k, t);
		if (!t.year && year && year > 1800) t.year = year;
		return t;
	};

	// The watched export is only used for what the history doesn't already say
	type Aggregate = {
		t: TraktTitle;
		last: string | null;
		episodes: { season: number; episode: number; date: string | null }[];
	};
	const aggregates: Aggregate[] = [];

	for (const file of files) {
		if (!/\.json$/i.test(file.name)) continue;
		let json: unknown;
		try {
			json = JSON.parse(file.text.replace(/^﻿/, ''));
		} catch {
			continue;
		}
		const name = baseName(file.name).toLowerCase();
		const isWatchlist = /watchlist/.test(name);
		const isList =
			/(^|[-_])(lists?|favorites|recommendations|collection|likes)([-_.]|$)/.test(name) && !isWatchlist;
		let used = false;
		for (const e of entriesOf(json)) {
			const type = str(e.type);
			// History: a play of a movie or an episode
			if ('watched_at' in e && (isObj(e.movie) || isObj(e.episode))) {
				const date = dayOf(e.watched_at);
				if (isObj(e.episode) && isObj(e.show)) {
					const t = title('tv', e.show);
					const s = num(e.episode.season);
					const n = num(e.episode.number);
					if (t && s !== null && n !== null && validEpisode(s, n)) {
						t.episodes.push({ season: s, episode: n, date });
						entries++;
						used = true;
					}
				} else if (isObj(e.movie)) {
					const t = title('movie', e.movie);
					if (t && date) {
						t.watches.push(date);
						entries++;
						used = true;
					}
				}
				continue;
			}
			// Ratings (of a season or an episode: not kept)
			if ('rated_at' in e && 'rating' in e) {
				const r = num(e.rating);
				const t = isObj(e.movie)
					? title('movie', e.movie)
					: isObj(e.show) && !isObj(e.episode) && type !== 'season'
						? title('tv', e.show)
						: null;
				if (t && r !== null && r >= 1) {
					t.rating = toStored(Math.min(r, 10));
					t.ratedAt = dayOf(e.rated_at);
					entries++;
					used = true;
				}
				continue;
			}
			// Comments and reviews
			if (isObj(e.comment) && str(e.comment.comment)) {
				const t = isObj(e.movie)
					? title('movie', e.movie)
					: isObj(e.show) && !isObj(e.episode)
						? title('tv', e.show)
						: null;
				if (t) {
					const text = str(e.comment.comment);
					if (!t.comments.includes(text)) t.comments.push(text);
					entries++;
					used = true;
				}
				continue;
			}
			// The watched export: totals per movie, and per episode for shows
			if ('plays' in e && (isObj(e.movie) || isObj(e.show))) {
				const date = dayOf(e.last_watched_at);
				if (isObj(e.movie)) {
					const t = title('movie', e.movie);
					if (t) aggregates.push({ t, last: date, episodes: [] });
				} else if (isObj(e.show)) {
					const t = title('tv', e.show);
					const eps: Aggregate['episodes'] = [];
					for (const s of Array.isArray(e.seasons) ? e.seasons : []) {
						if (!isObj(s)) continue;
						for (const ep of Array.isArray(s.episodes) ? s.episodes : []) {
							if (!isObj(ep)) continue;
							const sn = num(s.number);
							const en = num(ep.number);
							if (sn !== null && en !== null && validEpisode(sn, en))
								eps.push({ season: sn, episode: en, date: dayOf(ep.last_watched_at) });
						}
					}
					if (t) aggregates.push({ t, last: date, episodes: eps });
				}
				entries++;
				used = true;
				continue;
			}
			// The watchlist
			if ('listed_at' in e && isWatchlist && !isList) {
				const t = isObj(e.movie) ? title('movie', e.movie) : isObj(e.show) ? title('tv', e.show) : null;
				if (t) {
					t.watchlist = true;
					entries++;
					used = true;
				}
			}
		}
		if (used) usedFiles++;
	}

	for (const a of aggregates) {
		if (a.t.kind === 'movie') {
			if (!a.t.watches.length) {
				if (a.last) a.t.watches.push(a.last);
				else a.t.undated = true;
			}
		} else {
			const have = new Set(a.t.episodes.map((x) => `${x.season}:${x.episode}`));
			for (const ep of a.episodes) if (!have.has(`${ep.season}:${ep.episode}`)) a.t.episodes.push(ep);
		}
	}

	if (!entries) {
		throw new ImportError(
			'This does not look like a Trakt export. Upload the ZIP from Trakt → Settings → Data → Export (or its JSON files).'
		);
	}
	return { titles, files: usedFiles, entries };
}

interface Resolved {
	id: string;
	title: string | null;
	year: number | null;
	imageUrl: string | null;
}

/** TMDB's id for a title: Trakt's own TMDB id, then IMDb or TVDB through TMDB's /find, then the name */
async function resolveOne(t: TraktTitle, hasTmdb: boolean): Promise<Resolved | null> {
	const kind = t.kind;
	let id: string | null = t.ids.tmdb ? String(t.ids.tmdb) : null;
	let title: string | null = null;
	let year: number | null = null;
	let imageUrl: string | null = null;
	if (!id && hasTmdb) {
		for (const [source, value] of [
			['imdb_id', t.ids.imdb],
			['tvdb_id', kind === 'tv' ? t.ids.tvdb : undefined]
		] as const) {
			if (!value) continue;
			const f = await patiently(() => tmdbFind(source, String(value)));
			const hit = kind === 'movie' ? f.movies[0] : f.shows[0];
			if (hit) {
				id = String(hit);
				break;
			}
		}
	}
	if (!id && hasTmdb) {
		const hit = await findByTitle(kind, t.title, t.year);
		if (hit) return { id: hit.id, title: hit.title, year: hit.year, imageUrl: hit.imageUrl };
		return null;
	}
	if (!id) return null;
	// The poster and TMDB's own title (cached; skipped when TMDB can't be asked)
	if (hasTmdb) {
		try {
			const d = await patiently(() => getProvider('tmdb')!.details(kind, id!));
			title = d.title || null;
			year = d.year ? Number(d.year) : null;
			imageUrl = d.imageUrl ?? null;
		} catch {
			/* the id stands without a poster */
		}
	}
	return { id, title, year, imageUrl };
}

/** Finds each title's TMDB entry (Trakt's own TMDB id when it has one) and builds the plan */
export async function resolveTrakt(parsed: TraktParsed, onProgress?: Progress): Promise<Plan> {
	const hasTmdb = tmdbReady();
	const warnings: string[] = [];
	if (!hasTmdb) {
		warnings.push(
			"TMDB isn't set up, so titles are matched by the TMDB ids in your export only, and nothing gets a poster. Ask an admin to add a TMDB API key to look the rest up."
		);
	}
	const failures = { count: 0 };
	const found = await mapLimited(parsed.titles, 4, (t) => resolveOne(t, hasTmdb), onProgress, failures);
	if (failures.count)
		warnings.push(
			`${failures.count} titles could not be looked up because TMDB did not answer. They are listed as not found; upload the file again later to retry them.`
		);

	const items: PlanItem[] = parsed.titles.map((t, i) => {
		const hit = found[i];
		const dates = [...new Set(t.watches)].sort();
		const kind = t.kind;
		return {
			key: `${kind}:${t.ids.tmdb ?? t.ids.imdb ?? t.ids.trakt ?? normTitle(t.title)}`,
			kind,
			title: hit?.title || t.title,
			year: t.year ?? hit?.year ?? null,
			imageUrl: hit?.imageUrl ?? null,
			externalUrl: hit ? `https://www.themoviedb.org/${kind}/${hit.id}` : null,
			ref: hit ? { provider: 'tmdb', providerKind: kind, providerId: hit.id } : null,
			done: kind === 'movie' && (dates.length > 0 || t.undated),
			planned: t.watchlist && dates.length === 0 && !t.undated && t.episodes.length === 0,
			rating: t.rating,
			ratedAt: t.ratedAt,
			notes: t.comments.join('\n\n') || null,
			tags: [],
			logs: dates.map((date) => ({ date, rating: null, notes: null })),
			episodes: t.episodes,
			sourceTitle: t.title
		};
	});
	return { source: 'trakt', items: mergeSameRef(items), warnings };
}
