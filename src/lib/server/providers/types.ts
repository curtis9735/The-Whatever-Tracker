import type { NormalizedMetadata, SearchResult } from '$lib/types';

/** A dated release for the Calendar: a TV episode airing, a movie or a game coming out */
export interface ReleaseInput {
	kind: 'episode' | 'movie' | 'game';
	/** YYYY-MM-DD */
	date: string;
	season?: number;
	episode?: number;
	title?: string;
}

export interface Provider {
	id: string;
	label: string;
	/** Kind keys this provider can return, e.g. `tmdb:movie` */
	kinds: string[];
	/** Where to get credentials (shown in Settings → Online lookups) */
	docsUrl: string;
	/** Per-request budget in ms (BGG is slow and strictly rate limited) */
	timeoutMs: number;
	enabled(): boolean;
	/** One uncached request with the current credentials; throws ProviderError on failure. */
	test(signal?: AbortSignal): Promise<void>;
	search(q: string, kinds: string[], signal: AbortSignal): Promise<SearchResult[]>;
	/** `force` asks the source again even when the saved answer is still current */
	details(
		kind: string,
		id: string,
		signal?: AbortSignal,
		opts?: { force?: boolean }
	): Promise<NormalizedMetadata>;
}
