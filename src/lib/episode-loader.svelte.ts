import { untrack } from 'svelte';
import { TtlCache, errorMessage, isSharedUrl } from './episode-data';

export type LoadStatus = 'idle' | 'loading' | 'ok' | 'failed';

/**
 * TMDB-only answers (`/api/tv/...`) are the same for everyone and change slowly, so they are kept for
 * a few minutes: picking the same show or season again is instant. The per-user season endpoint is
 * never cached, as it changes after every tick; it is fetched again on `version` bumps and `reload()`.
 */
const SHARED_TTL = 5 * 60 * 1000;
const shared = new TtlCache<unknown>(SHARED_TTL);

export interface LoaderOptions<T> {
	/** Turns the JSON answer into what the component uses; throws when it isn't usable (status becomes 'failed') */
	parse: (raw: unknown) => T;
	/** Fetch again when what this returns changes (a version number bumped after a change) */
	refetchOn?: () => unknown;
	/** Runs when a fresh answer has landed (never for an aborted or replaced request) */
	onload?: (data: T) => void;
}

/**
 * Loads JSON for a URL that may change. Call it while a component is being set up: it owns an
 * `$effect`. The newest request wins: the previous one is aborted when the URL changes (or on
 * `refetchOn`/`reload()`) and when the component is destroyed. `data` is cleared when the URL changes,
 * but kept while the same URL is fetched again, so the screen doesn't flash. A `null` URL means nothing
 * to load (`status` is 'idle').
 */
export function jsonLoader<T>(getUrl: () => string | null, opts: LoaderOptions<T>) {
	let status = $state<LoadStatus>('idle');
	let data = $state<T | null>(null);
	let message = $state<string | null>(null);
	let tick = $state(0);
	let forced = false;
	let loadedUrl: string | null = null;
	let controller: AbortController | null = null;

	$effect(() => {
		const url = getUrl();
		void tick;
		opts.refetchOn?.();
		// Same URL again means a reload (a change was made): don't answer from the cache
		const fresh = forced || url === loadedUrl;
		forced = false;
		untrack(() => run(url, fresh));
		return () => controller?.abort();
	});

	function run(url: string | null, fresh: boolean) {
		controller?.abort();
		controller = null;
		message = null;
		if (url === null) {
			status = 'idle';
			data = null;
			loadedUrl = null;
			return;
		}
		if (url !== loadedUrl) data = null;
		const cacheable = isSharedUrl(url);
		if (cacheable && !fresh) {
			const hit = shared.get(url);
			if (hit !== undefined) {
				try {
					land(url, opts.parse(hit));
					return;
				} catch {
					shared.delete(url);
				}
			}
		}
		const c = (controller = new AbortController());
		status = 'loading';
		void fetchJson(url, c.signal, cacheable);
	}

	function land(url: string, value: T) {
		data = value;
		loadedUrl = url;
		status = 'ok';
		opts.onload?.(value);
	}

	async function fetchJson(url: string, signal: AbortSignal, cacheable: boolean) {
		try {
			const res = await fetch(url, { signal });
			const body: unknown = await res.json().catch(() => null);
			if (signal.aborted) return;
			if (!res.ok) {
				message = errorMessage(body);
				throw new Error('Request failed');
			}
			const value = opts.parse(body);
			if (cacheable) shared.set(url, body);
			land(url, value);
		} catch {
			// An aborted request (the URL changed, or the component went away) says nothing
			if (!signal.aborted) status = 'failed';
		}
	}

	return {
		get status() {
			return status;
		},
		get data() {
			return data;
		},
		/** The server's own explanation of a failure, when it gave one */
		get message() {
			return message;
		},
		/** Fetch again now (skips the cache) */
		reload() {
			forced = true;
			tick++;
		}
	};
}

/** Forgets the shared answers (tests) */
export const clearSharedEpisodeCache = () => shared.clear();
