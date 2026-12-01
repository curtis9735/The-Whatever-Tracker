// Looking titles up on TMDB for the imports that don't carry TMDB ids.

import { keys } from '../settings';
import { tmdbImage, tmdbSearchCandidates, type TmdbCandidate } from '../providers/tmdb';
import { ProviderError } from '../providers/util';
import { normTitle } from '$lib/import/sheet';
import { ImportError } from './yamtrack';

export const NO_TMDB =
	"TMDB isn't set up, and these imports find your titles there. Ask an admin to add a TMDB API key (Settings → Integrations), then try again.";

export const tmdbReady = () => !!keys().tmdbKey;

/**
 * The best hit for a title: the same name (after ignoring case, accents and punctuation) in the same
 * year, or a year off either way. A name that isn't the same is never taken, whatever the year says.
 * `year` null means the source doesn't know it: the first same-named hit wins.
 */
export function pickMatch(cands: TmdbCandidate[], title: string, year: number | null): TmdbCandidate | null {
	const want = normTitle(title);
	if (!want) return null;
	const same = cands.filter((c) => normTitle(c.title) === want || normTitle(c.originalTitle) === want);
	if (!same.length) return null;
	if (year === null) return same[0];
	let best: TmdbCandidate | null = null;
	let bestGap = 2;
	// Hits come most popular first, so the first of equal years wins
	for (const c of same) {
		if (c.year === null) continue;
		const gap = Math.abs(c.year - year);
		if (gap < bestGap) {
			best = c;
			bestGap = gap;
		}
	}
	return best;
}

export interface Found {
	id: string;
	title: string;
	year: number | null;
	imageUrl: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries a lookup a few times when TMDB asks to slow down */
export async function patiently<T>(fn: () => Promise<T>): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await fn();
		} catch (e) {
			if (e instanceof ProviderError && e.code === 'rate' && attempt < 3) {
				await sleep(1000 * (attempt + 1));
				continue;
			}
			throw e;
		}
	}
}

/** A movie or show by name: with the year first (movies), then without it, accepting a year off by one */
export async function findByTitle(
	kind: 'movie' | 'tv',
	title: string,
	year: number | null
): Promise<Found | null> {
	const found = (c: TmdbCandidate): Found => ({
		id: String(c.id),
		title: c.title || title,
		year: c.year,
		imageUrl: tmdbImage(c.posterPath, 'w342') ?? null
	});
	if (kind === 'movie' && year) {
		const exact = pickMatch(await patiently(() => tmdbSearchCandidates(kind, title, year)), title, year);
		if (exact && exact.year === year) return found(exact);
		const loose = pickMatch(await patiently(() => tmdbSearchCandidates(kind, title, null)), title, year);
		if (loose) return found(loose);
		return exact ? found(exact) : null;
	}
	const hit = pickMatch(await patiently(() => tmdbSearchCandidates(kind, title, null)), title, year);
	return hit ? found(hit) : null;
}

export interface Progress {
	(done: number, total: number): void;
}

/**
 * Runs `work` over the list a few at a time (TMDB is polite about rate, and so are we), reporting
 * progress. An auth error stops everything; any other error leaves that entry as `null`.
 */
export async function mapLimited<T, R>(
	list: T[],
	limit: number,
	work: (item: T) => Promise<R>,
	onProgress?: Progress,
	failures?: { count: number }
): Promise<(R | null)[]> {
	const out: (R | null)[] = new Array(list.length).fill(null);
	let next = 0;
	let done = 0;
	let fatal: unknown = null;
	async function worker() {
		while (!fatal) {
			const i = next++;
			if (i >= list.length) return;
			try {
				out[i] = await work(list[i]);
			} catch (e) {
				if (e instanceof ProviderError && e.code === 'auth') {
					fatal = new ImportError('TMDB rejected its API key. Ask an admin to check it, then try again.');
					return;
				}
				if (failures) failures.count++;
			}
			onProgress?.(++done, list.length);
		}
	}
	await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
	if (fatal) throw fatal;
	return out;
}
