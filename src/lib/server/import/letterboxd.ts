// Letterboxd's data export (Settings → Data → Export your data): a ZIP of CSV files. Movies only.
//   diary.csv      Date, Name, Year, Letterboxd URI, Rating, Rewatch, Tags, Watched Date
//   ratings.csv    Date, Name, Year, Letterboxd URI, Rating
//   watched.csv    Date, Name, Year, Letterboxd URI
//   watchlist.csv  Date, Name, Year, Letterboxd URI
//   reviews.csv    Date, Name, Year, Letterboxd URI, Rating, Rewatch, Review, Tags, Watched Date
// There are no TMDB ids, so each film is looked up by title and year.

import { parse } from 'csv-parse/sync';
import { normTitle } from '$lib/import/sheet';
import { toStored } from '$lib/ratings';
import { baseName, type InputFile } from './zip';
import { findByTitle, mapLimited, NO_TMDB, tmdbReady, type Progress } from './matching';
import type { Plan, PlanItem } from './plan';
import { ImportError } from './yamtrack';

export interface LbEntry {
	date: string;
	rating: number | null;
	rewatch: boolean;
	review: string | null;
}

export interface LbFilm {
	key: string;
	name: string;
	year: number | null;
	entries: LbEntry[];
	/** From ratings.csv (stored, 0-100) */
	rating: number | null;
	/** The day that rating was given (ratings.csv's Date) */
	ratedAt: string | null;
	watched: boolean;
	watchlist: boolean;
	/** A review that isn't tied to a day */
	review: string | null;
	tags: string[];
}

export interface LetterboxdParsed {
	films: LbFilm[];
}

type Kind = 'diary' | 'ratings' | 'watched' | 'watchlist' | 'reviews';
const KNOWN: Kind[] = ['diary', 'ratings', 'watched', 'watchlist', 'reviews'];

function readCsv(text: string, name: string): Record<string, string>[] {
	try {
		return parse(text, {
			columns: (header: string[]) => header.map((h) => h.trim().toLowerCase()),
			skip_empty_lines: true,
			bom: true,
			relax_column_count: true,
			trim: true
		});
	} catch {
		throw new ImportError(`Could not read ${name} as CSV.`);
	}
}

/** Which of the export's files this is: by name, or (for a file on its own) by its columns */
function kindOf(name: string, headers: string[]): Kind | null {
	const base = baseName(name)
		.toLowerCase()
		.replace(/\.csv$/, '');
	if ((KNOWN as string[]).includes(base)) return base as Kind;
	if (!headers.includes('name') || !headers.includes('year')) return null;
	if (headers.includes('review')) return 'reviews';
	if (headers.includes('watched date')) return 'diary';
	if (headers.includes('rating')) return 'ratings';
	return null;
}

const dateOnly = (v: string | undefined) => v?.trim().match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;

/** Letterboxd's stars (0.5 to 5) as the app's rating (1 to 10 out of 10) */
function stars(v: string | undefined) {
	const n = Number(v);
	if (!v?.trim() || !Number.isFinite(n) || n <= 0) return null;
	return toStored(Math.min(n, 5) * 2);
}

/**
 * Letterboxd's diary and review URIs are per entry, and the film's differs again, so rows from the
 * different files are joined by the film's name and year.
 */
const filmKey = (name: string, year: number | null) => `${normTitle(name)}|${year ?? ''}`;

/** Pure: reads the export's files into films with their diary entries, rating, shelf and review */
export function parseLetterboxd(files: InputFile[]): LetterboxdParsed {
	// The export has deleted/, orphaned/ and lists/ folders with CSVs of their own: only the main ones count
	const ignored = /(^|\/)(deleted|orphaned|lists|comments)\//i;
	const picked = new Map<Kind, { file: InputFile; rows: Record<string, string>[] }>();
	for (const file of files) {
		if (!/\.csv$/i.test(file.name) || ignored.test(file.name.replace(/\\/g, '/'))) continue;
		const rows = readCsv(file.text, baseName(file.name));
		const kind = kindOf(file.name, rows.length ? Object.keys(rows[0]) : []);
		if (!kind) continue;
		// Several folders: the shallowest wins
		const have = picked.get(kind);
		if (!have || file.name.split('/').length < have.file.name.split('/').length)
			picked.set(kind, { file, rows });
	}
	if (!picked.size) {
		throw new ImportError(
			'This does not look like a Letterboxd export. Upload the ZIP from Settings → Data → Export your data (or its diary, ratings, watched or watchlist CSV).'
		);
	}
	for (const [kind, { file, rows }] of picked) {
		if (rows.length && !('name' in rows[0] && 'year' in rows[0])) {
			throw new ImportError(
				`${baseName(file.name)} has no Name and Year columns, so it is not a Letterboxd ${kind} file.`
			);
		}
	}

	const films = new Map<string, LbFilm>();
	const film = (r: Record<string, string>) => {
		const name = (r.name ?? '').trim();
		if (!name) return null;
		const y = Number(r.year);
		const year = Number.isInteger(y) && y > 1800 && y < 2200 ? y : null;
		const key = filmKey(name, year);
		let f = films.get(key);
		if (!f) {
			f = {
				key,
				name,
				year,
				entries: [],
				rating: null,
				ratedAt: null,
				watched: false,
				watchlist: false,
				review: null,
				tags: []
			};
			films.set(key, f);
		}
		return f;
	};
	const addTags = (f: LbFilm, raw: string | undefined) => {
		for (const t of (raw ?? '').split(',')) {
			const tag = t.trim().replace(/\s+/g, ' ').slice(0, 40);
			if (tag && !f.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) f.tags.push(tag);
		}
	};
	const yes = (v: string | undefined) => /^(yes|true|1)$/i.test((v ?? '').trim());

	for (const r of picked.get('diary')?.rows ?? []) {
		const f = film(r);
		const date = dateOnly(r['watched date']) ?? dateOnly(r.date);
		if (!f || !date) continue;
		f.watched = true;
		addTags(f, r.tags);
		f.entries.push({ date, rating: stars(r.rating), rewatch: yes(r.rewatch), review: null });
	}
	for (const r of picked.get('ratings')?.rows ?? []) {
		const f = film(r);
		if (!f) continue;
		const rating = stars(r.rating);
		if (rating !== null) {
			f.rating = rating;
			f.ratedAt = dateOnly(r.date);
		}
		f.watched = true;
	}
	for (const r of picked.get('watched')?.rows ?? []) {
		const f = film(r);
		if (f) f.watched = true;
	}
	for (const r of picked.get('watchlist')?.rows ?? []) {
		const f = film(r);
		if (f) f.watchlist = true;
	}
	for (const r of picked.get('reviews')?.rows ?? []) {
		const f = film(r);
		const text = (r.review ?? '').trim();
		if (!f) continue;
		addTags(f, r.tags);
		const date = dateOnly(r['watched date']);
		if (date) {
			// The review belongs to the diary entry of that day (made if the diary doesn't have one)
			let e = f.entries.find((x) => x.date === date);
			if (!e) {
				e = { date, rating: stars(r.rating), rewatch: yes(r.rewatch), review: null };
				f.entries.push(e);
				f.watched = true;
			}
			if (text) e.review = e.review ? `${e.review}\n\n${text}` : text;
		} else if (text) {
			f.review = f.review ? `${f.review}\n\n${text}` : text;
		}
		if (f.rating === null && !date) f.rating = stars(r.rating);
	}
	return { films: [...films.values()] };
}

/** Finds each film on TMDB and builds the plan. A few lookups run at once, with progress. */
export async function resolveLetterboxd(parsed: LetterboxdParsed, onProgress?: Progress): Promise<Plan> {
	if (!tmdbReady()) throw new ImportError(NO_TMDB);
	const failures = { count: 0 };
	const found = await mapLimited(
		parsed.films,
		4,
		(f) => findByTitle('movie', f.name, f.year),
		onProgress,
		failures
	);
	const warnings: string[] = [];
	if (failures.count)
		warnings.push(
			`${failures.count} films could not be looked up because TMDB did not answer. They are listed as not found; upload the file again later to retry them.`
		);

	const items: PlanItem[] = parsed.films.map((f, i) => {
		const hit = found[i];
		const sorted = [...f.entries].sort((a, b) => a.date.localeCompare(b.date));
		const last = [...sorted].reverse().find((e) => e.rating !== null);
		const logs = sorted.map((e) => ({
			date: e.date,
			rating: e.rating,
			notes: [e.rewatch ? 'Rewatch' : null, e.review].filter(Boolean).join('\n\n') || null
		}));
		return {
			key: f.key,
			kind: 'movie',
			title: hit?.title ?? f.name,
			year: f.year,
			imageUrl: hit?.imageUrl ?? null,
			externalUrl: hit ? `https://www.themoviedb.org/movie/${hit.id}` : null,
			ref: hit ? { provider: 'tmdb', providerKind: 'movie', providerId: hit.id } : null,
			done: f.watched,
			// The watchlist only counts for films not watched
			planned: f.watchlist && !f.watched,
			rating: f.rating ?? last?.rating ?? null,
			ratedAt: f.rating !== null ? f.ratedAt : null,
			notes: f.review,
			tags: f.tags,
			logs,
			episodes: [],
			sourceTitle: f.name
		};
	});
	// Two Letterboxd films can land on the same TMDB movie (a re-listed title): merge them
	return { source: 'letterboxd', items: mergeSameRef(items), warnings };
}

/** Plan items that resolved to the same metadata entry become one */
export function mergeSameRef(items: PlanItem[]): PlanItem[] {
	const out: PlanItem[] = [];
	const byRef = new Map<string, PlanItem>();
	for (const p of items) {
		const k = p.ref ? `${p.ref.provider}:${p.ref.providerKind}:${p.ref.providerId}` : null;
		const prev = k ? byRef.get(k) : null;
		if (!prev) {
			if (k) byRef.set(k, p);
			out.push(p);
			continue;
		}
		prev.done ||= p.done;
		prev.planned = prev.planned && p.planned;
		if (prev.rating === null) {
			prev.rating = p.rating;
			prev.ratedAt = p.ratedAt;
		}
		if (p.status || prev.status) {
			const rank = { planned: 0, dropped: 1, active: 2, done: 3 };
			if (rank[p.status ?? 'planned'] > rank[prev.status ?? 'planned']) prev.status = p.status;
		}
		prev.subtitle ??= p.subtitle;
		prev.notes = [prev.notes, p.notes].filter(Boolean).join('\n\n') || null;
		for (const t of p.tags) if (!prev.tags.includes(t)) prev.tags.push(t);
		for (const l of p.logs) if (!prev.logs.some((x) => x.date === l.date)) prev.logs.push(l);
		prev.logs.sort((a, b) => a.date.localeCompare(b.date));
		prev.episodes.push(...p.episodes);
	}
	return out;
}
