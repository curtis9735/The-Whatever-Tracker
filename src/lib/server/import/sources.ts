// The sources an export can be imported from. A source reads its files into a parsed form (quick, and
// refuses what isn't its export), then resolves that into a Plan (slow: it looks titles up). Everything
// after that (preview, lists, applying, progress) is shared. To add a source, write parse() and
// resolve(), add it here, and add its kind to KIND_TARGETS in plan.ts if it brings in a new kind of list.

import { parseGoodreads, resolveGoodreads } from './goodreads';
import { parseLetterboxd, resolveLetterboxd } from './letterboxd';
import { parseNetflix, resolveNetflix } from './netflix';
import { parseTrakt, resolveTrakt } from './trakt';
import type { Progress } from './matching';
import type { Plan } from './plan';
import type { InputFile } from './zip';

interface ImportSource<P = unknown> {
	id: string;
	label: string;
	/** One line for the page: how to get the export file */
	instructions: string;
	/** What the upload takes (the file input's accept) */
	accept: string;
	/** What comes in, for the page */
	brings: string;
	parse(files: InputFile[]): P;
	resolve(parsed: P, onProgress?: Progress): Promise<Plan>;
}

const letterboxd: ImportSource<ReturnType<typeof parseLetterboxd>> = {
	id: 'letterboxd',
	label: 'Letterboxd',
	instructions: 'On letterboxd.com: Settings → Data → Export your data, then upload the ZIP here.',
	accept: '.zip,.csv,application/zip',
	brings: 'Films you watched (dated logs), ratings, your watchlist, and reviews as notes. Movies only.',
	parse: parseLetterboxd,
	resolve: resolveLetterboxd
};

const trakt: ImportSource<ReturnType<typeof parseTrakt>> = {
	id: 'trakt',
	label: 'Trakt',
	instructions: 'On trakt.tv: Settings → Data → Export, then upload the ZIP here.',
	accept: '.zip,.json,application/zip,application/json',
	brings: 'Movies and episodes you watched (dated), ratings, your watchlist, and comments as notes.',
	parse: parseTrakt,
	resolve: resolveTrakt
};

const goodreads: ImportSource<ReturnType<typeof parseGoodreads>> = {
	id: 'goodreads',
	label: 'Goodreads',
	instructions: 'On goodreads.com: My Books → Import and export → Export Library, then upload the CSV here.',
	accept: '.csv,.zip,text/csv,application/zip',
	brings:
		'Books with their shelf (read, currently reading, to-read), ratings, the date you read them, reviews as notes, and your other shelves as tags.',
	parse: parseGoodreads,
	resolve: resolveGoodreads
};

const netflix: ImportSource<ReturnType<typeof parseNetflix>> = {
	id: 'netflix',
	label: 'Netflix',
	instructions:
		'On netflix.com: Account → Profiles → your profile → Viewing activity → Download all, then upload the CSV here.',
	accept: '.csv,.zip,text/csv,application/zip',
	brings:
		"Movies and episodes you watched, with the day. Netflix doesn't say how much of a title was watched, so the preview lets you leave titles out.",
	parse: parseNetflix,
	resolve: resolveNetflix
};

/** Yamtrack has its own page flow (it needs no lookups) and is listed beside these */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const SOURCES: Record<string, ImportSource<any>> = { letterboxd, trakt, goodreads, netflix };

export const getSource = (id: string) => (Object.hasOwn(SOURCES, id) ? SOURCES[id] : null);
