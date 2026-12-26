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

export interface PlanPreview {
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
