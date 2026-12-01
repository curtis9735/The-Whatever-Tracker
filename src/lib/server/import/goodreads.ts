// Goodreads' library export (My Books → Import and export → Export Library): one CSV,
// goodreads_library_export.csv, with a row per book:
//   Book Id, Title, Author, Additional Authors, ISBN, ISBN13, My Rating (0-5, 0 = none), Binding,
//   Number of Pages, Year Published, Original Publication Year, Date Read, Date Added, Bookshelves,
//   Exclusive Shelf (read | currently-reading | to-read | a custom one), My Review, Private Notes,
//   Read Count, ...
// Books are found on Open Library by ISBN-13, then ISBN-10, then title and author.

import { parseTable } from '$lib/import/table';
import { toStored } from '$lib/ratings';
import { findBook } from '../providers/openlibrary';
import { baseName, type InputFile } from './zip';
import { mapLimited, type Progress } from './matching';
import { mergeSameRef } from './letterboxd';
import type { Plan, PlanItem } from './plan';
import { ImportError } from './yamtrack';

export interface GrBook {
	key: string;
	/** As Goodreads has it, series and all: "Dune (Dune, #1)" */
	title: string;
	author: string | null;
	isbn13: string | null;
	isbn: string | null;
	year: number | null;
	/** Stored rating (0-100) */
	rating: number | null;
	status: NonNullable<PlanItem['status']>;
	/** YYYY-MM-DD */
	dateRead: string | null;
	readCount: number;
	/** Goodreads' Binding mapped to the Books list's Format options */
	format: string | null;
	review: string | null;
	notes: string | null;
	tags: string[];
}

export interface GoodreadsParsed {
	books: GrBook[];
	truncated: boolean;
}

/** Goodreads wraps ISBNs so spreadsheets keep their zeros: ="0439023483", and ="" when there is none */
export function cleanCell(v: string | undefined) {
	return (v ?? '').replace(/^=/, '').replace(/^"|"$/g, '').trim();
}

function isbnOf(v: string | undefined, length: 10 | 13) {
	const s = cleanCell(v)
		.replace(/[^0-9Xx]/g, '')
		.toUpperCase();
	return s.length === length ? s : null;
}

/** Goodreads writes dates as YYYY/MM/DD */
function dateOf(v: string | undefined) {
	const m = (v ?? '').trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
	if (!m) return null;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
	return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };

/** Reviews are stored as HTML: <br/> becomes a line break, other tags and entities are cleaned up */
export function cleanReview(v: string | undefined) {
	const text = (v ?? '')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/?[a-z][^>]*>/gi, '')
		.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e: string) => ENTITIES[e])
		.replace(/\r\n?/g, '\n')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return text || null;
}

/** "Dune (Dune, #1)" is "Dune": the series is dropped before looking the book up */
export const bookTitle = (t: string) => t.replace(/\s*\([^()]*#[^()]*\)\s*$/, '').trim() || t.trim();

function formatOf(binding: string | undefined) {
	const b = (binding ?? '').toLowerCase();
	if (!b) return null;
	if (/audible|audio/.test(b)) return 'Audiobook';
	if (/kindle|ebook|e-book|nook|digital/.test(b)) return 'Ebook';
	if (/hardcover|hardback|library binding/.test(b)) return 'Hardcover';
	if (/paperback|mass market|softcover|trade/.test(b)) return 'Paperback';
	return null;
}

const BUILT_IN = new Set(['read', 'currently-reading', 'to-read']);
const DROPPED = /^(did-not-finish|dnf|abandoned|gave-up|stopped-reading)$/;

/** Pure: reads the export's CSV into books. Throws ImportError when it isn't a Goodreads export. */
export function parseGoodreads(files: InputFile[]): GoodreadsParsed {
	let found: { headers: string[]; rows: string[][]; truncated: boolean } | null = null;
	for (const file of files) {
		if (!/\.csv$/i.test(file.name)) continue;
		const t = parseTable(file.text);
		const h = t.headers.map((x) => x.toLowerCase());
		if (
			!h.includes('title') ||
			!h.includes('exclusive shelf') ||
			!(h.includes('book id') || h.includes('isbn13'))
		)
			continue;
		if (!found || baseName(file.name) === 'goodreads_library_export.csv') {
			found = { headers: h, rows: t.rows, truncated: t.truncated };
		}
	}
	if (!found) {
		throw new ImportError(
			'This does not look like a Goodreads export. On goodreads.com go to My Books → Import and export → Export Library, then upload the CSV (goodreads_library_export.csv).'
		);
	}
	const headers = found.headers;
	const col = (name: string) => headers.indexOf(name);
	const idx = {
		id: col('book id'),
		title: col('title'),
		author: col('author'),
		isbn: col('isbn'),
		isbn13: col('isbn13'),
		rating: col('my rating'),
		binding: col('binding'),
		year: col('year published'),
		origYear: col('original publication year'),
		dateRead: col('date read'),
		shelves: col('bookshelves'),
		shelf: col('exclusive shelf'),
		review: col('my review'),
		privateNotes: col('private notes'),
		readCount: col('read count')
	};

	const books: GrBook[] = [];
	found.rows.forEach((r, i) => {
		const get = (c: number) => (c >= 0 ? (r[c] ?? '') : '');
		const title = get(idx.title).trim();
		if (!title) return;
		const dateRead = dateOf(get(idx.dateRead));
		const shelf = get(idx.shelf).trim().toLowerCase();
		const status: GrBook['status'] =
			shelf === 'read'
				? 'done'
				: shelf === 'currently-reading'
					? 'active'
					: shelf === 'to-read'
						? 'planned'
						: DROPPED.test(shelf)
							? 'dropped'
							: dateRead
								? 'done'
								: 'planned';
		const stars = Number(get(idx.rating));
		const y = Number(get(idx.origYear) || get(idx.year));
		const tags: string[] = [];
		for (const t of get(idx.shelves).split(',')) {
			const tag = t.trim().replace(/\s+/g, ' ').slice(0, 40);
			if (tag && !BUILT_IN.has(tag.toLowerCase()) && !tags.some((x) => x.toLowerCase() === tag.toLowerCase()))
				tags.push(tag);
		}
		books.push({
			key: `gr:${get(idx.id).trim() || i}`,
			title,
			author: get(idx.author).trim() || null,
			isbn13: isbnOf(get(idx.isbn13), 13),
			isbn: isbnOf(get(idx.isbn), 10),
			year: Number.isInteger(y) && y > 0 && y < 2200 ? y : null,
			rating: Number.isFinite(stars) && stars > 0 ? toStored(Math.min(stars, 5) * 2) : null,
			status,
			dateRead,
			readCount: Math.max(0, Math.floor(Number(get(idx.readCount)) || 0)),
			format: formatOf(get(idx.binding)),
			review: cleanReview(get(idx.review)),
			notes: cleanReview(get(idx.privateNotes)),
			tags
		});
	});
	return { books, truncated: found.truncated };
}

/** Finds each book on Open Library and builds the plan. A couple of lookups run at once, with progress. */
export async function resolveGoodreads(parsed: GoodreadsParsed, onProgress?: Progress): Promise<Plan> {
	const failures = { count: 0 };
	const found = await mapLimited(
		parsed.books,
		2,
		(b) =>
			findBook({
				isbn13: b.isbn13 ?? undefined,
				isbn: b.isbn ?? undefined,
				title: bookTitle(b.title),
				author: b.author ?? undefined
			}),
		onProgress,
		failures
	);
	const warnings: string[] = [];
	if (failures.count)
		warnings.push(
			`${failures.count} books could not be looked up because Open Library did not answer. They are listed as not found; upload the file again later to retry them.`
		);
	if (parsed.truncated) warnings.push('Only the first 5000 books in the file were read.');
	const rereads = parsed.books.filter((b) => b.readCount > 1 && b.dateRead).length;
	if (rereads)
		warnings.push(
			`${rereads} books were read more than once. Goodreads only exports the last date, so each gets one log.`
		);

	const items: PlanItem[] = parsed.books.map((b, i) => {
		const hit = found[i];
		const logs = b.dateRead ? [{ date: b.dateRead, rating: b.rating, notes: b.review }] : [];
		// A review goes with the log of the day it was read, else with the book
		const notes = [logs.length ? null : b.review, b.notes].filter(Boolean).join('\n\n') || null;
		const year = hit?.year ? Number(hit.year) : b.year;
		return {
			key: b.key,
			kind: 'book',
			title: hit?.title ?? bookTitle(b.title),
			year: Number.isInteger(year) ? year : null,
			imageUrl: hit?.imageUrl ?? null,
			externalUrl: hit?.url ?? null,
			ref: hit ? { provider: 'openlibrary', providerKind: 'book', providerId: hit.id } : null,
			done: b.status === 'done',
			planned: b.status === 'planned',
			rating: b.rating,
			notes,
			tags: b.tags,
			logs,
			episodes: [],
			sourceTitle: b.title,
			status: b.status,
			subtitle: hit?.author ?? b.author,
			custom: b.format ? { format: b.format } : undefined
		};
	});
	// Two editions of one book can land on the same work: merge them
	return { source: 'goodreads', items: mergeSameRef(items), warnings };
}
