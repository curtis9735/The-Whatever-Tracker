// Netflix's viewing history: Account → Profiles → a profile → Viewing activity → Download all.
//   NetflixViewingHistory.csv   Title, Date   (newest first)
// The title is all Netflix says: a movie's name, or "Show: Season 1: Episode name" (with many
// variations, often with no season at all), so movies, shows and episodes are told apart by looking
// them up on TMDB. There are no ids, no release years and nothing about how much was watched, so the
// person goes through the matches before anything is saved (see `review` on the plan).

import { parse } from 'csv-parse/sync';
import { normTitle } from '$lib/import/sheet';
import type { TmdbShowSeason } from '$lib/episodes';
import { localDay } from '../day';
import {
	tmdbImage,
	tmdbSearchCandidates,
	tmdbSeason,
	tmdbTvShow,
	type TmdbCandidate
} from '../providers/tmdb';
import { baseName, type InputFile } from './zip';
import { mapLimited, NO_TMDB, patiently, tmdbReady, type Progress } from './matching';
import { mergeSameRef } from './letterboxd';
import type { Plan, PlanItem } from './plan';
import { ImportError } from './yamtrack';

interface NetflixRow {
	/** What Netflix called it */
	title: string;
	/** YYYY-MM-DD */
	date: string;
}

interface NetflixParsed {
	rows: NetflixRow[];
	/** Rows left out: no title, or a date that can't be read or is in the future */
	skipped: number;
}

const HOW_TO =
	'On netflix.com go to Account → Profiles → your profile → Viewing activity → Download all, and upload that CSV.';

// --- Reading the file -----------------------------------------------------------------------------

function readCsv(text: string, name: string): string[][] {
	try {
		// Netflix doesn't always double the quotes inside an episode name, hence relax_quotes
		return parse(text, {
			bom: true,
			skip_empty_lines: true,
			relax_column_count: true,
			relax_quotes: true,
			trim: true
		});
	} catch {
		throw new ImportError(`Could not read ${name} as CSV.`);
	}
}

interface DateParts {
	/** The two numbers that aren't the year, in the order written */
	a: number;
	b: number;
	year: number;
	sep: string;
	/** YYYY-MM-DD style: the order is already known */
	yearFirst: boolean;
}

function dateParts(value: string): DateParts | null {
	const m = value.trim().match(/^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})$/);
	if (!m) return null;
	const [, first, sep, middle, last] = m;
	if (first.length === 4)
		return last.length <= 2
			? { a: Number(middle), b: Number(last), year: Number(first), sep, yearFirst: true }
			: null;
	if (first.length > 2 || (last.length !== 2 && last.length !== 4)) return null;
	const year = last.length === 2 ? 2000 + Number(last) : Number(last);
	return { a: Number(first), b: Number(middle), year, sep, yearFirst: false };
}

/** The day, or null when there is no such day in the calendar */
function isoDate(p: DateParts, dayFirst: boolean): string | null {
	const swap = dayFirst && !p.yearFirst;
	const month = swap ? p.b : p.a;
	const day = swap ? p.a : p.b;
	const d = new Date(Date.UTC(p.year, month - 1, day));
	if (p.year < 1900 || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
	return d.toISOString().slice(0, 10);
}

/**
 * Netflix writes dates the way the account's country does, so whether 3/4 is March or April is decided
 * once for the whole file: by a number that can only be a day, else by the separator (dots are day
 * first), else by which reading keeps the file newest first.
 */
function isDayFirst(dates: DateParts[]) {
	const open = dates.filter((d) => !d.yearFirst);
	const over = (v: number) => v > 12 && v <= 31;
	const firstIsDay = open.filter((d) => over(d.a)).length;
	const secondIsDay = open.filter((d) => over(d.b)).length;
	if (firstIsDay !== secondIsDay) return firstIsDay > secondIsDay;
	if (open.some((d) => d.sep === '.')) return true;
	const newestFirst = (dayFirst: boolean) => {
		const list = dates.map((d) => isoDate(d, dayFirst)).filter((d): d is string => d !== null);
		return list.every((d, i) => i === 0 || d <= list[i - 1]);
	};
	return !newestFirst(false) && newestFirst(true);
}

/** Pure: reads the history file into titles and the days they were watched */
export function parseNetflix(files: InputFile[]): NetflixParsed {
	const rows: NetflixRow[] = [];
	const seen = new Set<string>();
	let skipped = 0;
	let found = false;
	let dataRequest = false;
	const today = localDay(Date.now());

	for (const file of files) {
		if (!/\.csv$/i.test(file.name)) continue;
		const [header = [], ...lines] = readCsv(file.text, baseName(file.name));
		const columns = header.map((h) => h.trim().toLowerCase());
		const titleAt = columns.indexOf('title');
		const dateAt = columns.indexOf('date');
		if (titleAt < 0 || dateAt < 0) {
			if (titleAt >= 0 && columns.includes('start time')) dataRequest = true;
			continue;
		}
		found = true;
		const read = lines.map((l) => ({ title: (l[titleAt] ?? '').trim(), parts: dateParts(l[dateAt] ?? '') }));
		const dayFirst = isDayFirst(read.flatMap((r) => (r.parts ? [r.parts] : [])));
		for (const r of read) {
			const date = r.parts ? isoDate(r.parts, dayFirst) : null;
			if (!r.title || !date || date > today) {
				skipped++;
				continue;
			}
			const k = `${date}|${r.title}`;
			if (seen.has(k)) continue;
			seen.add(k);
			rows.push({ title: r.title, date });
		}
	}

	if (!found && dataRequest) {
		throw new ImportError(
			`This is the file from Netflix's "download your personal information" request (ViewingActivity.csv), which can't be imported. ${HOW_TO}`
		);
	}
	if (!found) {
		throw new ImportError(
			`This does not look like a Netflix viewing history (no Title and Date columns). ${HOW_TO}`
		);
	}
	if (!rows.length) {
		throw new ImportError(
			skipped
				? `None of the rows in that file had a title and a date that could be read. ${HOW_TO}`
				: 'That viewing history is empty.'
		);
	}
	return { rows, skipped };
}

// --- Comparing names ------------------------------------------------------------------------------

/** normTitle, with what Netflix and TMDB write differently: apostrophes, "&" for "and", "vs." for "versus" */
const norm = (s: string) =>
	normTitle(
		s
			.replace(/['’‘ʼ′`´]/g, '')
			.replace(/&/g, ' and ')
			.replace(/\bvs\b/gi, 'versus')
	);
const noBrackets = (s: string) => s.replace(/\s*\([^()]*\)\s*$/, '');

const sameName = (cands: TmdbCandidate[], name: string) => {
	const want = norm(name);
	return want ? cands.filter((c) => norm(c.title) === want || norm(c.originalTitle) === want) : [];
};

// --- Telling titles apart -------------------------------------------------------------------------

const WORDS = [
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'ten',
	'eleven',
	'twelve',
	'thirteen',
	'fourteen',
	'fifteen',
	'sixteen',
	'seventeen',
	'eighteen',
	'nineteen',
	'twenty'
];
const NUMBER = `(\\d{1,4}|${WORDS.join('|')})`;
// "Chapter One" (in words) is how episodes are named, not seasons
const SEASON_LABEL = new RegExp(
	`^(?:(season|series|volume|part|book|collection)\\s+${NUMBER}|(chapter)\\s+(\\d{1,4})|(s)(\\d{1,2}))$`,
	'i'
);
const ONE_SEASON = /^(limited series|mini-?series)$/i;
const GENERIC_EPISODE = new RegExp(`^(?:episode|chapter|part)\\s+${NUMBER}$`, 'i');
const TRAILER = /\b(trailer|teaser)(\s+\d+)?$/i;

const numberOf = (s: string) => (/^\d+$/.test(s) ? Number(s) : WORDS.indexOf(s.toLowerCase()) + 1);
const segments = (title: string) => title.split(': ').map((p) => p.trim());

/** One way of reading a title as an episode */
interface Reading {
	show: string;
	/** The season label between the show and the episode name, if Netflix gave one */
	label: string | null;
	episode: string;
}

/**
 * The places a title can be split at a season label ("Season 2", "S2", "Limited Series", "Stranger
 * Things 3"), left to right. A label only counts with a show before it and an episode name after it.
 */
function labelledReadings(title: string): Reading[] {
	const parts = segments(title);
	const out: Reading[] = [];
	for (let i = 1; i < parts.length - 1; i++) {
		const part = parts[i];
		const show = parts.slice(0, i).join(': ');
		const n = norm(part);
		const numbered = [show, parts[0]].some((s) => {
			const name = norm(s);
			return !!name && n.startsWith(`${name} `) && /^\d+$/.test(n.slice(name.length + 1));
		});
		if (numbered || SEASON_LABEL.test(part) || ONE_SEASON.test(part))
			out.push({ show, label: part, episode: parts.slice(i + 1).join(': ') });
	}
	return out;
}

/** The ways of reading a title with no season label as "Show: Episode", longest show name first */
function prefixReadings(title: string): Reading[] {
	const parts = segments(title);
	const out: Reading[] = [];
	for (let i = parts.length - 1; i >= 1; i--)
		out.push({ show: parts.slice(0, i).join(': '), label: null, episode: parts.slice(i).join(': ') });
	return out;
}

// --- Matching episodes ----------------------------------------------------------------------------

interface EpisodeRef {
	season: number;
	episode: number;
}

interface EpisodeHit {
	at: EpisodeRef;
	/** Matched by a real name, not "Episode 3": good evidence that this is the right show */
	real: boolean;
}

/** The season a label points to. `sure` is false when Netflix may count differently from TMDB. */
function seasonOf(label: string, seasons: TmdbShowSeason[]): { n: number; sure: boolean } | null {
	const m = label.match(SEASON_LABEL);
	const kind = (m?.[1] ?? m?.[3] ?? m?.[5])?.toLowerCase();
	const number = m ? numberOf(m[2] ?? m[4] ?? m[6]) : null;
	if (kind === 'season' || kind === 'series' || kind === 's') return { n: number!, sure: true };
	const named = seasons.find((s) => s.name && norm(s.name) === norm(label));
	if (named) return { n: named.season_number, sure: true };
	if (ONE_SEASON.test(label)) return { n: 1, sure: true };
	if (number !== null) return { n: number, sure: false };
	const trailing = norm(label).match(/ (\d+)$/)?.[1];
	return trailing ? { n: Number(trailing), sure: false } : null;
}

/**
 * Finds one episode of a show, or null. Never guesses: a name two episodes share, or one TMDB doesn't
 * have, is left for the person to see. The season the label points to (season 1 when there is none) is
 * asked for first, and the others only when the episode isn't in it.
 */
async function findEpisode(id: string, seasons: TmdbShowSeason[], r: Reading): Promise<EpisodeHit | null> {
	const episodesOf = async (n: number) => (await patiently(() => tmdbSeason(id, n))).episodes ?? [];
	const rest = segments(r.episode);
	let label = r.label;
	// "Indigo League: ..." is a season's name, though it doesn't look like a label
	if (!label && rest.length > 1 && seasons.some((s) => s.name && norm(s.name) === norm(rest[0])))
		label = rest.shift()!;

	// After a season there can be more than the episode's name ("Chicago: The Pods Are Open!")
	const names = [rest.join(': ')];
	for (let i = 1; label && i < rest.length; i++) {
		// "Charlotte Trailer: Love Is Blind" is a trailer, not the episode of that name
		if (TRAILER.test(rest[i - 1])) break;
		names.push(rest.slice(i).join(': '));
	}
	// Netflix can repeat the show in the episode's name ("The Magic School Bus for Lunch" is "For Lunch")
	const again = `${norm(r.show)} `;
	for (const name of [...names]) if (norm(name).startsWith(again)) names.push(norm(name).slice(again.length));
	const hint = label ? seasonOf(label, seasons) : { n: 1, sure: false };
	const hinted = hint && seasons.some((s) => s.season_number === hint.n) ? hint : null;
	const regular = seasons.filter((s) => s.season_number > 0).map((s) => s.season_number);

	// The second round ignores a trailing "(...)" on both sides
	for (const key of [norm, (s: string) => norm(noBrackets(s))]) {
		for (const name of names) {
			const want = key(name);
			if (!want) continue;
			const generic = name.match(GENERIC_EPISODE);
			const namedIn = async (season: number) =>
				(await episodesOf(season))
					.filter((e) => e.name && e.episode_number && key(e.name) === want)
					.map((e) => ({ season, episode: e.episode_number! }));
			const only = (list: EpisodeRef[]) => (list.length === 1 ? { at: list[0], real: !generic } : null);

			// "Episode 3" with no label at all could be in any season, so it has to be the only one
			if (hinted && !(generic && !label)) {
				const here = await namedIn(hinted.n);
				if (here.length) return only(here);
				if (generic && hinted.sure) {
					const number = numberOf(generic[1]);
					if ((await episodesOf(hinted.n)).some((e) => e.episode_number === number))
						return { at: { season: hinted.n, episode: number }, real: false };
				}
			}
			if (generic && label) continue;
			const all: EpisodeRef[] = [];
			for (const n of regular) all.push(...(await namedIn(n)));
			if (all.length) return only(all);
			if (seasons.some((s) => s.season_number === 0)) {
				const specials = await namedIn(0);
				if (specials.length) return only(specials);
			}
		}
	}
	return null;
}

// --- Looking up -----------------------------------------------------------------------------------

/** A title and every day it was watched */
interface Watched {
	title: string;
	dates: string[];
}

interface ShowEntry {
	watched: Watched;
	reading: Reading;
}

type Outcome =
	| { type: 'movie'; watched: Watched; hit: TmdbCandidate | null }
	| {
			type: 'show';
			name: string;
			hit: TmdbCandidate | null;
			entries: { watched: Watched; at: EpisodeRef | null }[];
	  };

const searchShows = (name: string) => patiently(() => tmdbSearchCandidates('tv', name, null));
const showsNamed = async (name: string) => sameName(await searchShows(name), name);

/**
 * The same-named movie people most likely mean. The file has no release year, but a movie can't have
 * been watched before the year it came out.
 */
async function findMovie(w: Watched): Promise<TmdbCandidate | null> {
	const firstYear = Math.min(...w.dates.map((d) => Number(d.slice(0, 4))));
	const cands = await patiently(() => tmdbSearchCandidates('movie', w.title, null));
	return sameName(cands, w.title).find((c) => c.year === null || c.year <= firstYear) ?? null;
}

interface ShowMatch {
	hit: TmdbCandidate;
	found: (EpisodeHit | null)[];
	matched: number;
}

async function tryShow(hit: TmdbCandidate, entries: ShowEntry[]): Promise<ShowMatch> {
	const id = String(hit.id);
	const seasons = (await patiently(() => tmdbTvShow(id))).seasons ?? [];
	const found: (EpisodeHit | null)[] = [];
	for (const e of entries) found.push(await findEpisode(id, seasons, e.reading));
	return { hit, found, matched: found.filter(Boolean).length };
}

/**
 * Picks among shows of the same name (there are many remakes) by how many of the watched episodes each
 * one has. Ties go to the first, which is the most popular.
 */
async function matchShow(cands: TmdbCandidate[], entries: ShowEntry[]) {
	let best: ShowMatch | null = null;
	for (const hit of cands.slice(0, 3)) {
		const m = await tryShow(hit, entries);
		if (!best || m.matched > best.matched) best = m;
		if (m.matched === entries.length) break;
	}
	return best!;
}

/**
 * A show TMDB knows by another name ("Pokémon The Series" is "Pokémon" there): one of the top search
 * results is only taken when the episodes leave little doubt.
 */
async function matchRenamed(name: string, entries: ShowEntry[]) {
	let best: ShowMatch | null = null;
	for (const hit of (await searchShows(name)).slice(0, 3)) {
		const m = await tryShow(hit, entries);
		const named = new Set(m.found.flatMap((f) => (f?.real ? [`${f.at.season}:${f.at.episode}`] : [])));
		if (named.size >= 3 && m.matched >= entries.length * 0.6 && (!best || m.matched > best.matched)) best = m;
	}
	return best;
}

interface Pending {
	watched: Watched;
	/** Netflix gave a season label, so this is an episode of something */
	labelled: boolean;
	readings: Reading[];
	next: number;
	/** The first show TMDB has that some reading named, whether or not it proved to be the right one */
	maybe?: { name: string; hit: TmdbCandidate };
	/** The show it is an episode of, though no episode matched */
	of?: { name: string; hit: TmdbCandidate };
}

function pendingOf(watched: Watched): Pending {
	const labelled = labelledReadings(watched.title);
	return {
		watched,
		labelled: !!labelled.length,
		readings: labelled.length ? labelled : prefixReadings(watched.title),
		next: 0
	};
}

/**
 * The titles that start the same way, or carry a season label: looked for as a show's episodes first,
 * all of a show's together, and as movies only when they aren't one.
 */
async function resolveEpisodes(titles: Watched[]): Promise<Outcome[]> {
	const out: Outcome[] = [];
	const emit = (name: string, hit: TmdbCandidate, watched: Watched, at: EpisodeRef | null) =>
		out.push({ type: 'show', name, hit, entries: [{ watched, at }] });
	const chosen = new Map<string, TmdbCandidate>();
	const leftover: Pending[] = [];

	// Each round tries every title's next show name; what matches nothing moves on to a shorter one
	let pending = titles.map(pendingOf);
	while (pending.length) {
		const groups = new Map<
			string,
			{ name: string; cands: TmdbCandidate[]; rows: Pending[]; entries: ShowEntry[] }
		>();
		for (const p of pending) {
			let placed = false;
			while (!placed && p.next < p.readings.length) {
				const reading = p.readings[p.next++];
				const k = norm(reading.show);
				const known = chosen.get(k);
				const cands = known ? [known] : await showsNamed(reading.show);
				if (!cands.length) continue;
				const g = groups.get(k) ?? { name: reading.show, cands, rows: [], entries: [] };
				g.rows.push(p);
				g.entries.push({ watched: p.watched, reading });
				groups.set(k, g);
				p.maybe ??= { name: reading.show, hit: cands[0] };
				placed = true;
			}
			if (!placed) leftover.push(p);
		}
		pending = [];
		for (const [k, g] of groups) {
			const best = await matchShow(g.cands, g.entries);
			// Without a single episode or season label, a same-named show proves nothing
			const sure = best.matched > 0 || g.rows.some((p) => p.labelled);
			if (sure) chosen.set(k, best.hit);
			g.rows.forEach((p, i) => {
				const found = best.found[i];
				if (found) return emit(g.name, best.hit, p.watched, found.at);
				if (sure) p.of ??= { name: g.name, hit: best.hit };
				pending.push(p);
			});
		}
	}

	// Titles naming no show at all, gathered by their first name, may go by another one on TMDB
	const unnamed = new Map<string, { rows: Pending[]; entries: ShowEntry[] }>();
	for (const p of leftover) {
		if (p.maybe) continue;
		const reading = p.labelled ? p.readings[0] : p.readings[p.readings.length - 1];
		const g = unnamed.get(norm(reading.show)) ?? { rows: [], entries: [] };
		g.rows.push(p);
		g.entries.push({ watched: p.watched, reading });
		unnamed.set(norm(reading.show), g);
	}
	const done = new Set<Pending>();
	for (const g of unnamed.values()) {
		if (g.entries.length < 3) continue;
		const name = g.entries[0].reading.show;
		const best = await matchRenamed(name, g.entries);
		if (!best) continue;
		g.rows.forEach((p, i) => {
			const found = best.found[i];
			if (!found) return (p.of = { name, hit: best.hit });
			done.add(p);
			emit(name, best.hit, p.watched, found.at);
		});
	}

	const unknown = new Map<string, Extract<Outcome, { type: 'show' }>>();
	for (const p of leftover) {
		if (done.has(p)) continue;
		const movie = await findMovie(p.watched);
		if (movie) out.push({ type: 'movie', watched: p.watched, hit: movie });
		// "Show: Something" of a show TMDB has is an episode it calls otherwise, not a movie to add by name
		else if (p.of ?? p.maybe) {
			const show = (p.of ?? p.maybe)!;
			emit(show.name, show.hit, p.watched, null);
		} else if (p.labelled) {
			const name = p.readings[0].show;
			const show = unknown.get(norm(name)) ?? { type: 'show', name, hit: null, entries: [] };
			show.entries.push({ watched: p.watched, at: null });
			unknown.set(norm(name), show);
		} else out.push({ type: 'movie', watched: p.watched, hit: null });
	}
	return [...out, ...unknown.values()];
}

/** What is looked up together */
interface Unit {
	titles: Watched[];
	/** Titles that start the same way, or have a season label: probably a show */
	episodes: boolean;
}

async function resolveUnit(unit: Unit): Promise<Outcome[]> {
	if (unit.episodes) return resolveEpisodes(unit.titles);
	// A title on its own is a movie, unless it turns out to be "Show: Episode name"
	const watched = unit.titles[0];
	const movie = await findMovie(watched);
	if (movie) return [{ type: 'movie', watched, hit: movie }];
	return resolveEpisodes([watched]);
}

/** Distinct titles, with those that start the same way gathered so their show is looked up once */
function unitsOf(rows: NetflixRow[]): Unit[] {
	const titles = new Map<string, Watched>();
	for (const r of rows) {
		const w = titles.get(r.title) ?? { title: r.title, dates: [] };
		w.dates.push(r.date);
		titles.set(r.title, w);
	}
	const groups = new Map<string, Watched[]>();
	for (const w of titles.values()) {
		const parts = segments(w.title);
		const k = parts.length > 1 ? norm(parts[0]) : `\n${w.title}`;
		groups.set(k, [...(groups.get(k) ?? []), w]);
	}
	return [...groups.values()].map((list) => ({
		titles: list,
		episodes: list.length > 1 || labelledReadings(list[0].title).length > 0
	}));
}

/** What a unit becomes when TMDB didn't answer: listed as not found */
const unanswered = (unit: Unit): Outcome[] =>
	unit.titles.map((watched) => {
		const reading = labelledReadings(watched.title)[0];
		return reading
			? { type: 'show', name: reading.show, hit: null, entries: [{ watched, at: null }] }
			: { type: 'movie', watched, hit: null };
	});

// --- The plan -------------------------------------------------------------------------------------

const distinct = (dates: string[]) => [...new Set(dates)].sort();

function planItem(kind: 'movie' | 'tv', name: string, hit: TmdbCandidate | null): PlanItem {
	return {
		key: hit ? `${kind}:${hit.id}` : `${kind}:name:${norm(name) || name}`,
		kind,
		title: hit?.title || name,
		year: hit?.year ?? null,
		imageUrl: (hit && tmdbImage(hit.posterPath, 'w342')) ?? null,
		externalUrl: hit ? `https://www.themoviedb.org/${kind}/${hit.id}` : null,
		ref: hit ? { provider: 'tmdb', providerKind: kind, providerId: String(hit.id) } : null,
		done: kind === 'movie',
		planned: false,
		rating: null,
		notes: null,
		tags: [],
		logs: [],
		episodes: [],
		sourceTitle: name
	};
}

/** Finds each title on TMDB and builds the plan. A few lookups run at once, with progress. */
export async function resolveNetflix(parsed: NetflixParsed, onProgress?: Progress): Promise<Plan> {
	if (!tmdbReady()) throw new ImportError(NO_TMDB);
	const units = unitsOf(parsed.rows);
	const failures = { count: 0 };
	const found = await mapLimited(units, 4, resolveUnit, onProgress, failures);

	const warnings: string[] = [];
	if (failures.count)
		warnings.push(
			`${failures.count} titles or shows could not be looked up because TMDB did not answer. They are listed as not found; upload the file again later to retry them.`
		);
	if (parsed.skipped)
		warnings.push(
			`${parsed.skipped} rows were left out because they had no title, or a date that couldn't be read or is in the future.`
		);

	// One item per title or show, however many rows and lookups led to it
	const items = new Map<string, PlanItem>();
	const item = (kind: 'movie' | 'tv', name: string, hit: TmdbCandidate | null) => {
		const fresh = planItem(kind, name, hit);
		const have = items.get(fresh.key);
		if (have) return have;
		items.set(fresh.key, fresh);
		return fresh;
	};
	const unmatchedEpisodes: NonNullable<Plan['unmatchedEpisodes']> = [];

	for (const o of units.flatMap((u, i) => found[i] ?? unanswered(u))) {
		if (o.type === 'movie') {
			const p = item('movie', o.watched.title, o.hit);
			const dates = distinct([...p.logs.map((l) => l.date), ...o.watched.dates]);
			p.logs = dates.map((date) => ({ date, rating: null, notes: null }));
			continue;
		}
		if (!o.hit) {
			// A show TMDB doesn't have: nothing of it can be imported but the title itself
			const p = item('tv', o.name, null);
			p.status = 'active';
			p.dates = distinct([...(p.dates ?? []), ...o.entries.flatMap((e) => e.watched.dates)]);
			continue;
		}
		for (const { watched, at } of o.entries) {
			if (at) item('tv', o.name, o.hit).episodes.push(...watched.dates.map((date) => ({ ...at, date })));
			else for (const date of watched.dates) unmatchedEpisodes.push({ title: watched.title, date });
		}
	}
	unmatchedEpisodes.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

	return {
		source: 'netflix',
		items: mergeSameRef([...items.values()]),
		warnings,
		review: true,
		// Netflix's date can be a day off the one the person logged themselves (time zones, late nights)
		nearDays: 1,
		unmatchedEpisodes
	};
}
