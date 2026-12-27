import { userAgent } from '../settings';
import type { NormalizedMetadata, SearchResult } from '$lib/types';
import type { Provider } from './types';
import { cached, createLimiter, fetchOk, ProviderError, withTimeout } from './util';

// Open Library: no key, but a descriptive User-Agent is asked for. Covers are loaded by the browser.
const BASE = 'https://openlibrary.org';
const COVERS = 'https://covers.openlibrary.org/b/id';
const DAY = 86_400_000;
const limiter = createLimiter(250);
const SEARCH_FIELDS = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,subject';

const WORK_ID = /^OL\d+W$/;

async function olGet<T>(path: string, params: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
	const url = new URL(BASE + path);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return limiter(async () => {
		const res = await fetchOk(url, {
			headers: { 'User-Agent': userAgent(), Accept: 'application/json' },
			signal: withTimeout(signal, 10000),
			label: 'Open Library'
		});
		return (await res.json()) as T;
	}, signal);
}

export function coverUrl(coverId: number | string, size: 'S' | 'M' | 'L' = 'M') {
	return `${COVERS}/${coverId}-${size}.jpg`;
}

interface OlDoc {
	key: string;
	title?: string;
	author_name?: string[];
	first_publish_year?: number;
	cover_i?: number;
	number_of_pages_median?: number;
	subject?: string[];
}

interface OlWork {
	key?: string;
	title?: string;
	description?: string | { value?: string };
	subjects?: string[];
	covers?: number[];
	first_publish_date?: string;
}

interface OlEdition {
	title?: string;
	works?: { key: string }[];
	covers?: number[];
	number_of_pages?: number;
	publish_date?: string;
}

/** A book found by ISBN or by title and author, as far as the importers and scanner need */
export interface BookMatch {
	/** Work key such as OL45883W */
	id: string;
	title: string;
	author?: string;
	year?: string;
	imageUrl?: string;
	pages?: number;
	url: string;
}

export function workId(key: string | undefined) {
	const m = key?.match(/(OL\d+W)$/);
	return m ? m[1] : undefined;
}

export function cleanIsbn(isbn: string) {
	return isbn.replace(/[\s-]/g, '').toUpperCase();
}

export function isIsbn(code: string) {
	const c = cleanIsbn(code);
	return /^\d{13}$/.test(c) || /^\d{9}[\dX]$/.test(c);
}

/** ISBN-13 barcodes (Bookland EAN) start with 978 or 979 */
export function isBookBarcode(code: string) {
	return /^97[89]\d{10}$/.test(code);
}

function workUrl(id: string) {
	return `${BASE}/works/${id}`;
}

function authors(names?: string[]) {
	return names?.filter(Boolean).slice(0, 3).join(', ') || undefined;
}

export function normalizeBookDoc(d: OlDoc): SearchResult | null {
	const id = workId(d.key);
	if (!id || !d.title) return null;
	const year = d.first_publish_year ? String(d.first_publish_year) : undefined;
	return {
		provider: 'openlibrary',
		kind: 'book',
		kindKey: 'openlibrary:book',
		id,
		title: d.title,
		year,
		subtitle: authors(d.author_name),
		imageUrl: d.cover_i ? coverUrl(d.cover_i, 'M') : undefined,
		url: workUrl(id)
	};
}

function descriptionOf(w: OlWork) {
	const raw = typeof w.description === 'string' ? w.description : w.description?.value;
	if (!raw) return undefined;
	// Descriptions often end with a "----" rule followed by source links
	return (
		raw
			.split(/\r?\n-{3,}/)[0]
			.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
			.trim() || undefined
	);
}

export function normalizeBookDetails(id: string, work: OlWork, doc?: OlDoc | null): NormalizedMetadata {
	const author = authors(doc?.author_name);
	const year =
		(doc?.first_publish_year ? String(doc.first_publish_year) : undefined) ??
		work.first_publish_date?.match(/\d{4}/)?.[0];
	const subjects = [...new Set((work.subjects ?? doc?.subject ?? []).map((s) => s.trim()).filter(Boolean))];
	const cover = doc?.cover_i ?? work.covers?.find((c) => c > 0);
	const pages = doc?.number_of_pages_median;
	return {
		provider: 'openlibrary',
		kind: 'book',
		kindKey: 'openlibrary:book',
		id,
		title: work.title ?? doc?.title ?? 'Untitled',
		year,
		subtitle: author,
		description: descriptionOf(work),
		imageUrl: cover ? coverUrl(cover, 'M') : undefined,
		largeImageUrl: cover ? coverUrl(cover, 'L') : undefined,
		url: workUrl(id),
		genres: subjects.slice(0, 8),
		facts: [
			['Author', author],
			['First published', year],
			['Pages', pages ? String(pages) : undefined],
			['Subjects', subjects.slice(0, 6).join(', ')]
		]
			.filter((f): f is [string, string] => !!f[1])
			.map(([label, value]) => ({ label, value }))
	};
}

/** The search index row for one work (author names, year and pages live there, not in the work record) */
async function docForWork(
	id: string,
	signal?: AbortSignal,
	opts: { force?: boolean } = {}
): Promise<OlDoc | null> {
	return cached(
		`ol:doc:${id}`,
		7 * DAY,
		async () => {
			const json = await olGet<{ docs?: OlDoc[] }>(
				'/search.json',
				{ q: `key:/works/${id}`, fields: SEARCH_FIELDS, limit: '1' },
				signal
			);
			return json.docs?.[0] ?? null;
		},
		opts
	);
}

export async function searchBooks(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
	const q = query.trim();
	if (!q) return [];
	return cached(`ol:search:${q.toLowerCase()}`, 7 * DAY, async () => {
		const json = await olGet<{ docs?: OlDoc[] }>(
			'/search.json',
			{ q, fields: SEARCH_FIELDS, limit: '20' },
			signal
		);
		return (json.docs ?? []).map(normalizeBookDoc).filter((r): r is SearchResult => !!r);
	});
}

export async function bookDetails(
	key: string,
	signal?: AbortSignal,
	opts: { force?: boolean } = {}
): Promise<NormalizedMetadata> {
	const id = workId(key);
	if (!id || !WORK_ID.test(id)) throw new Error('Bad Open Library id');
	const work = await cached(`ol:work:${id}`, 30 * DAY, () => olGet<OlWork>(`/works/${id}.json`, {}, signal), {
		staleIfError: true,
		force: opts.force
	});
	// A refresh must not carry on without the search row: it would wipe the saved author and year
	const doc = await docForWork(id, signal, opts).catch((e) => {
		if (opts.force) throw e;
		return null;
	});
	return normalizeBookDetails(id, work, doc);
}

/** Looks an ISBN-10 or ISBN-13 up; null when Open Library doesn't know it */
export async function bookByIsbn(isbn: string, signal?: AbortSignal): Promise<BookMatch | null> {
	const code = cleanIsbn(isbn);
	if (!isIsbn(code)) return null;
	const edition = await cached(
		`ol:isbn:${code}`,
		(v) => (v ? 30 * DAY : DAY),
		async () => {
			try {
				return await olGet<OlEdition>(`/isbn/${code}.json`, {}, signal);
			} catch (e) {
				if (e instanceof ProviderError && e.status === 404) return null;
				throw e;
			}
		}
	);
	const id = workId(edition?.works?.[0]?.key);
	if (!edition || !id) return null;
	const doc = await docForWork(id, signal).catch(() => null);
	const cover = doc?.cover_i ?? edition.covers?.find((c) => c > 0);
	return {
		id,
		title: doc?.title ?? edition.title ?? 'Untitled',
		author: authors(doc?.author_name),
		year: doc?.first_publish_year
			? String(doc.first_publish_year)
			: edition.publish_date?.match(/\d{4}/)?.[0],
		imageUrl: cover ? coverUrl(cover, 'M') : undefined,
		pages: edition.number_of_pages ?? doc?.number_of_pages_median,
		url: workUrl(id)
	};
}

function norm(s: string) {
	return s
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/\(.*?\)/g, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

/** "The Hobbit: There and Back Again" matches "The Hobbit" */
function sameTitle(a: string, b: string) {
	const [x, y] = [norm(a.split(':')[0]), norm(b.split(':')[0])];
	return !!x && x === y;
}

function sameAuthor(want: string, have?: string[]) {
	const w = norm(want);
	if (!w || !have?.length) return true;
	const last = w.split(' ').pop()!;
	return have.some((h) => {
		const n = norm(h);
		return n.includes(last) || w.includes(n.split(' ').pop() ?? '#');
	});
}

/**
 * Finds a book the way an importer knows it: ISBN first (13, then 10), then title and author.
 * Returns the work key with basic info, or null.
 */
export async function findBook(
	input: { isbn13?: string; isbn?: string; title: string; author?: string },
	signal?: AbortSignal
): Promise<BookMatch | null> {
	for (const isbn of [input.isbn13, input.isbn]) {
		if (!isbn || !isIsbn(isbn)) continue;
		const hit = await bookByIsbn(isbn, signal).catch((e) => {
			if ((e as Error).name === 'AbortError') throw e;
			return null;
		});
		if (hit) return hit;
	}
	const title = input.title?.trim();
	if (!title) return null;
	const params: Record<string, string> = { title, fields: SEARCH_FIELDS, limit: '10' };
	if (input.author?.trim()) params.author = input.author.trim();
	const docs = await cached(`ol:find:${norm(title)}:${norm(input.author ?? '')}`, 7 * DAY, async () => {
		const json = await olGet<{ docs?: OlDoc[] }>('/search.json', params, signal);
		return json.docs ?? [];
	});
	const best = docs.find(
		(d) => d.title && sameTitle(d.title, title) && sameAuthor(input.author ?? '', d.author_name)
	);
	const found = best && workId(best.key);
	if (!best || !found) return null;
	return {
		id: found,
		title: best.title!,
		author: authors(best.author_name),
		year: best.first_publish_year ? String(best.first_publish_year) : undefined,
		imageUrl: best.cover_i ? coverUrl(best.cover_i, 'M') : undefined,
		pages: best.number_of_pages_median,
		url: workUrl(found)
	};
}

export const openlibrary: Provider = {
	id: 'openlibrary',
	label: 'Open Library',
	kinds: ['openlibrary:book'],
	docsUrl: 'https://openlibrary.org/developers/api',
	timeoutMs: 10000,
	enabled: () => true,
	async test(signal) {
		await olGet('/works/OL45883W.json', {}, signal);
	},
	async search(q, _kinds, signal): Promise<SearchResult[]> {
		return searchBooks(q, signal);
	},
	async details(kind, id, signal, opts) {
		if (kind !== 'book') throw new Error('Bad Open Library kind');
		return bookDetails(id, signal, opts);
	}
};
