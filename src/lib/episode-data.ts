// What the episode pickers and the tracker load from the app's episode endpoints, and the plain logic
// around it (parsing, which episodes are out, a short-lived cache). The reactive part is
// episode-loader.svelte.ts.

/** One time someone watched an episode (from `/items/:id/episodes`) */
export interface Play {
	id: number;
	logId: number | null;
	date: string | null;
	shared: number;
}

/** An episode of a season; `plays` is only there on the per-user endpoint */
export interface SeasonEpisode {
	number: number;
	name: string | null;
	airDate: string | null;
	aired: boolean;
	plays?: Play[];
}

/** `/items/:id/episodes?season=N`: TMDB's episodes with this user's plays (or only the plays, when TMDB failed) */
export interface SeasonView {
	ok: boolean;
	error?: string;
	episodes: (SeasonEpisode & { plays: Play[] })[];
	unlisted: { number: number; plays: Play[] }[];
}

export interface GuideSeason {
	number: number;
	aired: number;
	episodeCount: number;
}

/** `/api/tv/:tmdbId`: a show's seasons and how many episodes of each are out */
export interface ShowGuide {
	ended: boolean;
	lastAired: { season: number; episode: number } | null;
	seasons: GuideSeason[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The per-user season view. Throws when the answer isn't one. */
export function parseSeasonView(raw: unknown): SeasonView {
	if (!isRecord(raw) || !Array.isArray(raw.episodes)) throw new Error('Not a season');
	return { ...raw, unlisted: Array.isArray(raw.unlisted) ? raw.unlisted : [] } as unknown as SeasonView;
}

/**
 * A season's episode list from either endpoint. Throws when it isn't one, or when TMDB couldn't be
 * reached and there is nothing but a failure to show (the per-user endpoint answers `ok: false` then).
 */
export function parseEpisodeList(raw: unknown): SeasonEpisode[] {
	if (!isRecord(raw) || !Array.isArray(raw.episodes)) throw new Error('Not a season');
	if (raw.ok === false && !raw.episodes.length) throw new Error('No episodes');
	return raw.episodes as SeasonEpisode[];
}

/** The show guide. Throws when the answer isn't one. */
export function parseShowGuide(raw: unknown): ShowGuide {
	if (!isRecord(raw) || !Array.isArray(raw.seasons)) throw new Error('Not a show');
	return raw as unknown as ShowGuide;
}

/** The server's own message for a failed request, when it sent one */
export function errorMessage(body: unknown): string | null {
	return isRecord(body) && typeof body.message === 'string' ? body.message : null;
}

/** The episodes that are out, or all of them */
export function selectableEpisodes<E extends { aired: boolean }>(episodes: E[], airedOnly: boolean): E[] {
	return airedOnly ? episodes.filter((e) => e.aired) : episodes;
}

/** Seasons worth offering: with an episode out, or (when not aired-only) with any episode listed */
export function selectableSeasons(seasons: GuideSeason[], airedOnly: boolean): GuideSeason[] {
	return seasons.filter((s) => (airedOnly ? s.aired > 0 : s.episodeCount > 0));
}

/**
 * The episode to have picked once a season's list has loaded: the current one when it is on offer (or
 * when it is what the form started with), otherwise the first one on offer.
 */
export function pickEpisode(
	offered: { number: number }[],
	current: number | null | undefined,
	keepCurrent: boolean
): number | null | undefined {
	if (keepCurrent || offered.some((e) => e.number === current)) return current;
	return offered[0]?.number ?? null;
}

/** Whether a URL answers the same for everyone and for a while (TMDB's own data, not this user's plays) */
export const isSharedUrl = (url: string) => url.startsWith('/api/tv/');

/** Answers kept for `ttl` ms; `now` is injectable for tests */
export class TtlCache<T> {
	#entries = new Map<string, { at: number; value: T }>();
	#ttl: number;
	#now: () => number;
	#max: number;

	constructor(ttl: number, now: () => number = Date.now, max = 100) {
		this.#ttl = ttl;
		this.#now = now;
		this.#max = max;
	}

	get(key: string): T | undefined {
		const e = this.#entries.get(key);
		if (!e) return undefined;
		if (this.#now() - e.at >= this.#ttl) {
			this.#entries.delete(key);
			return undefined;
		}
		return e.value;
	}

	set(key: string, value: T) {
		this.#entries.delete(key);
		this.#entries.set(key, { at: this.#now(), value });
		if (this.#entries.size > this.#max) this.#entries.delete(this.#entries.keys().next().value!);
	}

	delete(key: string) {
		this.#entries.delete(key);
	}

	clear() {
		this.#entries.clear();
	}
}
