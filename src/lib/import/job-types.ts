// What the import page and the server's background import tell each other (client-safe types).

export interface KindTotals {
	kind: string;
	label: string;
	/** Titles that will be imported; one listed twice counts once */
	items: number;
	newItems: number;
	existingItems: number;
	/** The part of `existingItems` that gets something new */
	updatedItems: number;
	/** Titles not found at the metadata source (not part of `items` unless they're included) */
	unmatched: number;
	logsAdded: number;
	logsSkipped: number;
	ratings: number;
	planned: number;
	episodesAdded: number;
	episodesSkipped: number;
	notes: number;
	tags: number;
}

export interface ListChoice {
	id: number;
	name: string;
	itemCount: number;
}

export interface KindLists {
	kind: string;
	label: string;
	/** The person's own lists that fit; the first is the default */
	options: ListChoice[];
	/** What 'new' would create */
	newName: string;
}

/** One title of an import the person can go through before it is saved (Netflix) */
export interface ReviewTitle {
	/** The plan item's key, sent back to leave the title out */
	key: string;
	kind: string;
	title: string;
	year: number | null;
	imageUrl: string | null;
	/** What the export called it */
	sourceTitle: string;
	/** The first and last day watched in the export (YYYY-MM-DD) */
	firstDate: string | null;
	lastDate: string | null;
	outcome: 'new' | 'updated' | 'unchanged';
	/** What importing it adds and skips: the kind's totals are the sums of these */
	logsAdded: number;
	logsSkipped: number;
	episodesAdded: number;
	episodesSkipped: number;
}

/** What the person narrowed a reviewed import down to */
export interface ImportSelection {
	/** Only what was watched on or after this day (YYYY-MM-DD) */
	since: string | null;
	/** Keys of the titles to leave out */
	exclude: string[];
}

export interface PlanPreview {
	/** Only for imports that are gone through title by title: the matched titles, newest watched first */
	titles?: ReviewTitle[];
	/** Episodes whose show was found but whose name clearly matched none of its episodes */
	unmatchedEpisodes?: { title: string; date: string | null }[];
	kinds: KindTotals[];
	lists: KindLists[];
	/** Titles that weren't found, per kind (what the export called them) */
	notFound: { kind: string; title: string; year: number | null; logs: number }[];
	warnings: string[];
}

export interface ImportResult {
	kinds: KindTotals[];
	createdLists: string[];
	skippedUnmatched: number;
}

export type JobStatus =
	| { state: 'matching'; done: number; total: number }
	| { state: 'ready'; source: string; preview: PlanPreview }
	| { state: 'importing'; done: number; total: number }
	| { state: 'done'; result: ImportResult }
	| { state: 'error'; message: string }
	| { state: 'expired' };
