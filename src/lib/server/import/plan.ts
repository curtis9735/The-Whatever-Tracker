// The shared part of the Letterboxd, Trakt and Goodreads imports. A source turns its export
// into a Plan (the items, logs, ratings and statuses to write, with each title already matched to its
// metadata source); this file previews and applies any Plan. Preview and apply share one code path
// (processItem), so the preview's numbers are exactly what the import then does.

import { and, eq, isNull } from 'drizzle-orm';
import { db, rawDb, schema } from '../db';
import { reindexItem } from '../search/local';
import { createCategoryFromTemplate, listCategories } from '../services/categories';
import { insertWatches, watchedEpisodes } from '../services/episodes';
import { localDay, refreshAverageRating, refreshLastLogged, writeTags } from '../services/items';
import { findExisting } from '../services/provider-items';
import { TEMPLATE_BY_KEY } from '../templates';
import { normTitle } from '$lib/import/sheet';
import { isTrackedShow } from '$lib/episodes';
import type { StatusDef } from '$lib/types';
import type { ImportResult, KindLists, KindTotals, PlanPreview } from '$lib/import/job-types';

export type { ImportResult, KindLists, KindTotals, PlanPreview };

/** What a list is called and found by for each kind of thing an import brings in */
interface KindTarget {
	label: string;
	/** The template a missing list is created from */
	template: string;
	/** The provider kind a list holds, like tmdb:movie */
	kindKey: string;
}

export const KIND_TARGETS: Record<string, KindTarget> = {
	movie: { label: 'Movies', template: 'movies', kindKey: 'tmdb:movie' },
	tv: { label: 'TV shows', template: 'tv-shows', kindKey: 'tmdb:tv' },
	book: { label: 'Books', template: 'books', kindKey: 'openlibrary:book' }
};

interface ProviderRefInput {
	provider: string;
	/** movie, tv, ... (the item's provider_kind column) */
	providerKind: string;
	providerId: string;
}

interface PlanLog {
	/** YYYY-MM-DD */
	date: string;
	/** Stored rating (0-100) */
	rating: number | null;
	notes: string | null;
}

export interface PlanItem {
	/** Unique within the plan */
	key: string;
	kind: string;
	title: string;
	year: number | null;
	imageUrl: string | null;
	externalUrl: string | null;
	/** The metadata source's entry; null when the title wasn't found there */
	ref: ProviderRefInput | null;
	/** Marked watched or read, with or without dated logs */
	done: boolean;
	/** On the watchlist or to-read shelf */
	planned: boolean;
	/**
	 * Stored rating (0-100) and notes that belong to the item rather than to a dated entry. A rating or
	 * note only lives on a log, so they go on the log of the latest dated entry (when the plan has one and
	 * none carries a rating itself), else on a log dated `ratedAt` (when the source says when), else today.
	 */
	rating: number | null;
	/** When the source says the item-level rating was given (YYYY-MM-DD) */
	ratedAt?: string | null;
	notes: string | null;
	tags: string[];
	logs: PlanLog[];
	episodes: { season: number; episode: number; date: string | null }[];
	/** What the export called it, shown in the not-found list */
	sourceTitle: string;
	/**
	 * The status group the export puts it in (read, currently reading, to-read, did not finish). When
	 * set it decides the status; when left out, watched/planned/ratings decide it as before.
	 */
	status?: 'planned' | 'active' | 'done' | 'dropped';
	/** Shown under the title (a book's author) */
	subtitle?: string | null;
	/** Values for the list's own fields, used only for fields the target list has (new items only) */
	custom?: Record<string, string>;
}

export interface Plan {
	source: string;
	items: PlanItem[];
	/** Things worth telling the person (a lookup that was skipped, titles that couldn't be looked up) */
	warnings: string[];
}

interface ImportOptions {
	/** The list each kind goes into: one of the person's list ids, or 'new' to create it from the template */
	lists: Record<string, number | 'new'>;
	/** Also add titles that weren't found, as plain items without details */
	includeUnmatched: boolean;
}

// --- Target lists ---------------------------------------------------------------------------

/** An import only ever uses and changes the importer's own lists and items */
const ownLists = (userId: number) => listCategories(userId).filter((c) => c.access === 'owner');

function listChoices(userId: number, kinds: string[]): KindLists[] {
	const lists = ownLists(userId);
	return kinds.map((kind) => {
		const t = KIND_TARGETS[kind];
		const template = TEMPLATE_BY_KEY.get(t.template);
		const name = (template?.name ?? t.label).toLowerCase();
		const fits = lists
			.filter((c) => c.providerKinds.includes(t.kindKey) || c.name.toLowerCase() === name)
			.sort((a, b) => b.itemCount - a.itemCount);
		return {
			kind,
			label: t.label,
			options: fits.map((c) => ({ id: c.id, name: c.name, itemCount: c.itemCount })),
			newName: template?.name ?? t.label
		};
	});
}

/** The person's choices, checked: anything that isn't one of their fitting lists falls back to the default */
export function resolveOptions(
	userId: number,
	kinds: string[],
	asked: Partial<Record<string, unknown>>,
	includeUnmatched: boolean
): ImportOptions {
	const lists: ImportOptions['lists'] = {};
	for (const c of listChoices(userId, kinds)) {
		const want = asked[c.kind];
		lists[c.kind] =
			want === 'new'
				? 'new'
				: c.options.some((o) => o.id === Number(want))
					? Number(want)
					: (c.options[0]?.id ?? 'new');
	}
	return { lists, includeUnmatched };
}

// --- One item -------------------------------------------------------------------------------

export interface Delta {
	created: boolean;
	/** An existing item that got something new */
	updated: boolean;
	logsAdded: number;
	logsSkipped: number;
	ratingSet: boolean;
	/** Put on the watchlist (or to-read shelf) */
	plannedSet: boolean;
	episodesAdded: number;
	episodesSkipped: number;
	notesAdded: boolean;
	tagsAdded: number;
}

const emptyDelta = (): Delta => ({
	created: false,
	updated: false,
	logsAdded: 0,
	logsSkipped: 0,
	ratingSet: false,
	plannedSet: false,
	episodesAdded: 0,
	episodesSkipped: 0,
	notesAdded: false,
	tagsAdded: 0
});

interface KindCtx {
	categoryId: number | null;
	statuses: StatusDef[];
	/** Keys of the list's item-level fields */
	fieldKeys: Set<string>;
	/** The list's items with no metadata source, by normalized title (for titles that weren't found) */
	manual: Map<string, number> | null;
}

const groupKey = (statuses: StatusDef[], group: StatusDef['group']) =>
	statuses.find((s) => s.group === group)?.key ?? null;

function manualIndex(categoryId: number) {
	const rows = db()
		.select({ id: schema.items.id, title: schema.items.title })
		.from(schema.items)
		.where(and(eq(schema.items.categoryId, categoryId), isNull(schema.items.provider)))
		.orderBy(schema.items.id)
		.all();
	const out = new Map<string, number>();
	for (const r of rows) {
		const k = normTitle(r.title);
		if (k && !out.has(k)) out.set(k, r.id);
	}
	return out;
}

/** A log to write: the plan's own, or one made from the item's rating and notes */
interface WantedLog extends PlanLog {
	/** Made up from an item-level rating or note the source gave no date for: dated today, written once */
	undated?: boolean;
}

const joinText = (a: string | null, b: string | null) =>
	!b || (a ?? '').includes(b) ? a : a ? `${a}\n\n${b}` : b;

/**
 * The logs a plan item stands for: its dated logs, plus its own rating and notes. Those go on the log
 * of its latest entry (the day it was watched or read), or, with no entries, on one dated when the
 * source says it was rated, or today. A rating isn't added when an entry already has one: the entries'
 * own ratings are the ratings.
 */
export function wantedLogs(
	p: Pick<PlanItem, 'logs' | 'rating' | 'notes'> & { ratedAt?: string | null },
	today: string
): WantedLog[] {
	const logs: WantedLog[] = p.logs.map((l) => ({ ...l }));
	const rating = p.rating !== null && !logs.some((l) => l.rating !== null) ? p.rating : null;
	if (rating === null && !p.notes) return logs;
	const latest = logs.reduce<WantedLog | null>((a, l) => (!a || l.date >= a.date ? l : a), null);
	if (latest) {
		latest.rating ??= rating;
		latest.notes = joinText(latest.notes, p.notes);
	} else {
		logs.push({ date: p.ratedAt ?? today, rating, notes: p.notes, undated: !p.ratedAt });
	}
	return logs;
}

/**
 * Works out (and, unless `dry`, writes) what one planned item changes. Never overwrites: a status only
 * moves on from planned or empty, logs are kept one per day (a rating or note for a day that already
 * has a log fills that log's empty ones), and episodes the show already has plays for are left alone,
 * so importing the same export again adds nothing. Returns the item's id when something was written.
 */
function processItem(
	userId: number,
	ctx: KindCtx,
	p: PlanItem,
	dry: boolean,
	provenance: string
): { delta: Delta; itemId: number | null } {
	const d = emptyDelta();
	const statuses = ctx.statuses;
	const existingId = p.ref
		? findExisting(userId, p.ref.provider, p.ref.providerKind, p.ref.providerId, { ownOnly: true })
		: (ctx.manual?.get(normTitle(p.title)) ?? null);

	// What the export says about it
	const seen = p.done || p.logs.length > 0 || p.episodes.length > 0 || p.rating !== null;
	const wanted: StatusDef['group'] | null = p.status
		? p.status
		: seen
			? p.kind === 'tv' && !p.done
				? 'active'
				: 'done'
			: p.planned
				? 'planned'
				: null;
	const wantedKey = wanted ? (groupKey(statuses, wanted) ?? statuses[0]?.key ?? null) : null;

	let itemId: number | null = existingId;
	let cur: typeof schema.items.$inferSelect | undefined;
	let newStatus: string | null | undefined; // undefined: leave as it is
	if (existingId) {
		cur = db().select().from(schema.items).where(eq(schema.items.id, existingId)).get()!;
		const curGroup = statuses.find((s) => s.key === cur!.status)?.group ?? null;
		// Watching moves a planned (or status-less) item on; the watchlist never changes an item with a status
		if (wanted === 'planned') {
			if (!cur.status && wantedKey) {
				newStatus = wantedKey;
				d.plannedSet = true;
			}
		} else if (wanted && wantedKey && (!cur.status || curGroup === 'planned') && wantedKey !== cur.status) {
			newStatus = wantedKey;
		}
	} else {
		d.created = true;
		newStatus = wantedKey ?? statuses[0]?.key ?? null;
		d.plannedSet = wanted === 'planned';
	}

	// Logs: one per day for the importer. A day that already has a log keeps it, and only its empty
	// rating or notes are filled in; a rating or note with no date at all is written once.
	type Have = { id: number | null; date: string; rating: number | null; notes: string | null };
	const existing: (Have & { undated: number })[] = itemId
		? (rawDb()
				.prepare(
					`SELECT id, date, rating, notes, json_extract(external, '$.undated') IS NOT NULL AS undated
					 FROM item_logs WHERE item_id = ? AND user_id = ? ORDER BY id`
				)
				.all(itemId, userId) as (Have & { undated: number })[])
		: [];
	const byDate = new Map<string, Have>();
	for (const l of existing) if (!byDate.has(l.date)) byDate.set(l.date, l);
	const hadUndated = existing.some((l) => l.undated);
	const newLogs: WantedLog[] = [];
	const fills: { id: number; rating: number | null; notes: string | null }[] = [];
	for (const l of wantedLogs(p, localDay(Date.now()))) {
		if (l.undated && hadUndated) {
			d.logsSkipped++;
			continue;
		}
		const have = byDate.get(l.date);
		if (!have) {
			byDate.set(l.date, { id: null, date: l.date, rating: l.rating, notes: l.notes });
			newLogs.push(l);
			continue;
		}
		const rating = l.rating !== null && have.rating === null ? l.rating : have.rating;
		const notes = l.notes && !have.notes ? l.notes : have.notes;
		if (have.id === null || (rating === have.rating && notes === have.notes)) {
			d.logsSkipped++;
			continue;
		}
		if (rating !== have.rating) d.ratingSet = true;
		if (notes !== have.notes) d.notesAdded = true;
		fills.push({ id: have.id, rating, notes });
		have.rating = rating;
		have.notes = notes;
	}
	d.logsAdded = newLogs.length;
	if (newLogs.some((l) => l.rating !== null)) d.ratingSet = true;
	if (newLogs.some((l) => l.notes)) d.notesAdded = true;

	// Episodes of shows linked to TMDB: the same rule as the Yamtrack import
	const tracked = !!p.ref && isTrackedShow(p.ref);
	let plays: { season: number; episode: number; watchedAt: string | null }[] = [];
	if (tracked && p.episodes.length) {
		const owned = new Set(
			(itemId ? watchedEpisodes(itemId, userId) : []).map((w) => `${w.season}:${w.episode}`)
		);
		const unique = new Map<string, (typeof plays)[number]>();
		for (const e of p.episodes) {
			if (owned.has(`${e.season}:${e.episode}`)) continue;
			unique.set(`${e.season}:${e.episode}:${e.date ?? ''}`, {
				season: e.season,
				episode: e.episode,
				watchedAt: e.date
			});
		}
		plays = [...unique.values()].sort(
			(a, b) =>
				(a.watchedAt ?? '').localeCompare(b.watchedAt ?? '') || a.season - b.season || a.episode - b.episode
		);
		d.episodesAdded = plays.length;
		d.episodesSkipped = p.episodes.length - plays.length;
	}

	// Tags
	let currentTags: string[] = [];
	if (itemId && p.tags.length) {
		currentTags = db()
			.select({ name: schema.tags.name })
			.from(schema.itemTags)
			.innerJoin(schema.tags, eq(schema.itemTags.tagId, schema.tags.id))
			.where(eq(schema.itemTags.itemId, itemId))
			.all()
			.map((t) => t.name);
	}
	const lower = new Set(currentTags.map((t) => t.toLowerCase()));
	const addTags = [...new Map(p.tags.map((t) => [t.toLowerCase(), t])).values()].filter(
		(t) => !lower.has(t.toLowerCase())
	);
	d.tagsAdded = addTags.length;

	if (existingId) {
		d.updated =
			newStatus !== undefined ||
			d.ratingSet ||
			d.notesAdded ||
			d.logsAdded > 0 ||
			fills.length > 0 ||
			d.episodesAdded > 0 ||
			d.tagsAdded > 0;
	}
	if (dry) return { delta: d, itemId: null };

	// --- Writing ---
	if (cur && itemId) {
		const patch: Partial<typeof schema.items.$inferInsert> = {};
		if (newStatus !== undefined) patch.status = newStatus;
		if (plays.length) {
			// Progress typed in by hand is replaced by the episodes
			const custom = { ...cur.custom };
			delete custom.current_season;
			delete custom.current_episode;
			patch.custom = custom;
		}
		if (Object.keys(patch).length) {
			db()
				.update(schema.items)
				.set({ ...patch, updatedAt: new Date() })
				.where(eq(schema.items.id, itemId))
				.run();
		}
	} else {
		const row = db()
			.insert(schema.items)
			.values({
				userId,
				categoryId: ctx.categoryId!,
				title: p.title,
				subtitle: p.subtitle ?? null,
				status: newStatus ?? null,
				custom: Object.fromEntries(Object.entries(p.custom ?? {}).filter(([k]) => ctx.fieldKeys.has(k))),
				provider: p.ref?.provider ?? null,
				providerKind: p.ref?.providerKind ?? null,
				providerId: p.ref?.providerId ?? null,
				externalUrl: p.externalUrl
			})
			.returning({ id: schema.items.id })
			.get();
		itemId = row.id;
		if (!p.ref) ctx.manual?.set(normTitle(p.title), itemId);
		if (p.imageUrl) {
			const img = db()
				.insert(schema.images)
				.values({ userId, itemId, kind: 'url_link', sourceUrl: p.imageUrl })
				.returning({ id: schema.images.id })
				.get();
			db().update(schema.items).set({ coverImageId: img.id }).where(eq(schema.items.id, itemId)).run();
		}
	}

	for (const f of fills) {
		db()
			.update(schema.itemLogs)
			.set({ rating: f.rating, notes: f.notes })
			.where(eq(schema.itemLogs.id, f.id))
			.run();
	}
	for (const l of newLogs) {
		db()
			.insert(schema.itemLogs)
			.values({
				itemId,
				userId,
				date: l.date,
				rating: l.rating,
				notes: l.notes,
				external: { imported: provenance, ...(l.undated ? { undated: true } : {}) }
			})
			.run();
	}
	if (newLogs.length) refreshLastLogged(itemId, userId);
	if (newLogs.length || fills.length) refreshAverageRating(itemId, userId);
	if (plays.length) insertWatches(userId, itemId, plays, { onlyNew: false });
	return { delta: d, itemId };
}

// --- Totals ---------------------------------------------------------------------------------

const emptyTotals = (kind: string): KindTotals => ({
	kind,
	label: KIND_TARGETS[kind]?.label ?? kind,
	items: 0,
	newItems: 0,
	existingItems: 0,
	updatedItems: 0,
	unmatched: 0,
	logsAdded: 0,
	logsSkipped: 0,
	ratings: 0,
	planned: 0,
	episodesAdded: 0,
	episodesSkipped: 0,
	notes: 0,
	tags: 0
});

type Outcome = 'new' | 'updated' | 'unchanged';

function countTitle(t: KindTotals, outcome: Outcome, by: 1 | -1) {
	t.items += by;
	if (outcome === 'new') t.newItems += by;
	else t.existingItems += by;
	if (outcome === 'updated') t.updatedItems += by;
}

/** A title listed twice is one title: new wins over updated, updated over unchanged */
function addTo(t: KindTotals, seen: Map<string, Outcome>, ctx: KindCtx, p: PlanItem, d: Delta) {
	// Titles without details only share an item when the list already exists (see processItem)
	const title = p.ref
		? JSON.stringify([p.ref.provider, p.ref.providerKind, p.ref.providerId])
		: ctx.manual
			? JSON.stringify([p.kind, normTitle(p.title)])
			: p.key;
	const before = seen.get(title);
	const outcome: Outcome =
		d.created || before === 'new' ? 'new' : d.updated || before === 'updated' ? 'updated' : 'unchanged';
	if (before) countTitle(t, before, -1);
	countTitle(t, outcome, 1);
	seen.set(title, outcome);
	t.logsAdded += d.logsAdded;
	t.logsSkipped += d.logsSkipped;
	if (d.ratingSet) t.ratings++;
	if (d.plannedSet) t.planned++;
	t.episodesAdded += d.episodesAdded;
	t.episodesSkipped += d.episodesSkipped;
	if (d.notesAdded) t.notes++;
	t.tags += d.tagsAdded;
}

export const kindsOf = (plan: Plan) => [...new Set(plan.items.map((i) => i.kind))];

function kindContext(userId: number, kind: string, choice: number | 'new'): KindCtx {
	if (choice === 'new') {
		const t = TEMPLATE_BY_KEY.get(KIND_TARGETS[kind].template);
		const fieldKeys = new Set(
			(t?.fields ?? []).filter((f) => (f.scope ?? 'item') === 'item').map((f) => f.key)
		);
		return { categoryId: null, statuses: t?.statuses ?? [], fieldKeys, manual: null };
	}
	const cat = ownLists(userId).find((c) => c.id === choice)!;
	const fieldKeys = new Set(
		db()
			.select({ key: schema.fieldDefinitions.key })
			.from(schema.fieldDefinitions)
			.where(and(eq(schema.fieldDefinitions.categoryId, cat.id), eq(schema.fieldDefinitions.scope, 'item')))
			.all()
			.map((f) => f.key)
	);
	return { categoryId: cat.id, statuses: cat.statuses, fieldKeys, manual: manualIndex(cat.id) };
}

/** The numbers for the preview page, for the lists it would pick: nothing is written */
export function previewPlan(userId: number, plan: Plan): PlanPreview {
	const kinds = kindsOf(plan);
	const options = resolveOptions(userId, kinds, {}, false);
	const totals = new Map(kinds.map((k) => [k, emptyTotals(k)]));
	const ctxs = new Map(kinds.map((k) => [k, kindContext(userId, k, options.lists[k])]));
	const notFound: PlanPreview['notFound'] = [];
	const seen = new Map<string, Outcome>();
	for (const p of plan.items) {
		const t = totals.get(p.kind)!;
		if (!p.ref) {
			t.unmatched++;
			notFound.push({ kind: p.kind, title: p.sourceTitle, year: p.year, logs: p.logs.length });
			continue;
		}
		const ctx = ctxs.get(p.kind)!;
		addTo(t, seen, ctx, p, processItem(userId, ctx, p, true, '').delta);
	}
	return {
		kinds: [...totals.values()],
		lists: listChoices(userId, kinds),
		notFound,
		warnings: plan.warnings
	};
}

interface ApplyHooks {
	onProgress?: (done: number, total: number) => void;
}

const CHUNK = 40;
const tick = () => new Promise<void>((r) => setImmediate(r));

/**
 * Writes the plan in small transactions, letting the server breathe between them. Safe to run again
 * (after a restart, or on the same export a second time): anything already there is skipped.
 */
export async function applyPlan(
	userId: number,
	plan: Plan,
	options: ImportOptions,
	hooks: ApplyHooks = {}
): Promise<ImportResult> {
	const kinds = kindsOf(plan);
	const createdLists: string[] = [];
	const ctxs = new Map<string, KindCtx>();
	// New lists are made in the same transaction as the first chunk of items (or alone if there are none),
	// so a failure there leaves no empty lists behind
	const makeLists = () => {
		for (const kind of kinds) {
			let choice = options.lists[kind] ?? 'new';
			if (choice === 'new') {
				const cat = createCategoryFromTemplate(userId, KIND_TARGETS[kind].template);
				createdLists.push(cat.name);
				choice = cat.id;
			}
			ctxs.set(kind, kindContext(userId, kind, choice));
		}
	};
	const totals = new Map(kinds.map((k) => [k, emptyTotals(k)]));
	const todo = plan.items.filter((p) => p.ref || options.includeUnmatched);
	const seen = new Map<string, Outcome>();
	let skippedUnmatched = 0;
	if (!options.includeUnmatched) {
		for (const p of plan.items) {
			if (p.ref) continue;
			skippedUnmatched++;
			totals.get(p.kind)!.unmatched++;
		}
	}
	if (!todo.length) db().transaction(makeLists);
	for (let i = 0; i < todo.length; i += CHUNK) {
		const written = new Set<number>();
		// One chunk is all or nothing: its items, logs, episodes and tags go in together. Only a chunk that
		// committed is skipped on a re-run; the search index follows once it has.
		db().transaction(() => {
			if (i === 0) makeLists();
			for (const p of todo.slice(i, i + CHUNK)) {
				const { delta, itemId } = processItem(userId, ctxs.get(p.kind)!, p, false, plan.source);
				addTo(totals.get(p.kind)!, seen, ctxs.get(p.kind)!, p, delta);
				if (itemId) written.add(itemId);
			}
			for (const p of todo.slice(i, i + CHUNK)) {
				const id = applyTags(userId, ctxs.get(p.kind)!, p);
				if (id) written.add(id);
			}
		});
		for (const id of written) reindexItem(id);
		hooks.onProgress?.(Math.min(i + CHUNK, todo.length), todo.length);
		await tick();
	}
	return { kinds: [...totals.values()], createdLists, skippedUnmatched };
}

/** Tags are added to the item's own (the importer owns the list) */
function applyTags(userId: number, ctx: KindCtx, p: PlanItem): number | null {
	if (!p.tags.length) return null;
	const id = p.ref
		? findExisting(userId, p.ref.provider, p.ref.providerKind, p.ref.providerId, { ownOnly: true })
		: (ctx.manual?.get(normTitle(p.title)) ?? null);
	if (!id) return null;
	const current = db()
		.select({ name: schema.tags.name })
		.from(schema.itemTags)
		.innerJoin(schema.tags, eq(schema.itemTags.tagId, schema.tags.id))
		.where(eq(schema.itemTags.itemId, id))
		.all()
		.map((t) => t.name);
	const have = new Set(current.map((t) => t.toLowerCase()));
	const add = [...new Map(p.tags.map((t) => [t.toLowerCase(), t])).values()].filter(
		(t) => !have.has(t.toLowerCase())
	);
	if (add.length) writeTags(userId, id, [...current, ...add]);
	return id;
}
