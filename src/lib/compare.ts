import { toDisplay } from './ratings';
import type { StatusDef } from './types';

/*
 * The Compare view of a shared list: everyone's rating and status side by side. All the working-out
 * lives here (pure, so it's easy to test); the server only gathers who rated what.
 */

/** Someone with the list: the viewer first, then the owner, then the rest by name */
export interface ComparePerson {
	id: number;
	/** Display name ("You" is for the screen to say, using `you`) */
	name: string;
	you: boolean;
}

/** One person's say on one item: null status = they haven't tracked it */
export interface CompareEntry {
	status: string | null;
	/** 0-100 (a person's average of their rated logs), null = not rated */
	rating: number | null;
	/**
	 * What they thought is sealed from the viewer (status and rating are then null): they have tried
	 * it, and it stays out of gaps, averages and agreement
	 */
	sealed?: boolean;
	/** Set with `sealed`: they have a rating */
	rated?: boolean;
}

export interface CompareItem {
	id: number;
	title: string;
	/** One per person, in the same order as the people */
	entries: CompareEntry[];
}

/** A gap this big (in points out of 10) counts as a disagreement */
const DISAGREE_AT = 3;
/** "Agree" means within this many points */
const AGREE_WITHIN = 1;

const COMPARE_FILTERS = ['all', 'want', 'mine', 'theirs', 'disagree'] as const;
export type CompareFilter = (typeof COMPARE_FILTERS)[number];

export function parseCompareFilter(raw: unknown): CompareFilter {
	return (COMPARE_FILTERS as readonly unknown[]).includes(raw) ? (raw as CompareFilter) : 'all';
}

/** 'title', 'gap', or 'person:<id>' (that person's rating, highest first) */
type CompareSort = string;

export function parseCompareSort(raw: unknown, people: ComparePerson[]): CompareSort {
	if (raw === 'gap' || raw === 'title') return raw;
	const m = /^person:(\d+)$/.exec(String(raw ?? ''));
	return m && people.some((p) => p.id === Number(m[1])) ? String(raw) : 'title';
}

/** The ratings people gave, in points out of 10 */
function points(item: CompareItem): number[] {
	return item.entries.flatMap((e) => (e.rating === null ? [] : [toDisplay(e.rating)!]));
}

/** A gap in points without floating-point noise: averages can have a decimal (4.1 - 1.1) */
export const roundGap = (gap: number) => Math.round(gap * 10) / 10;

/** Highest minus lowest rating, in points out of 10; null unless at least two people rated it */
export function gapOf(item: CompareItem): number | null {
	const p = points(item);
	return p.length < 2 ? null : roundGap(Math.max(...p) - Math.min(...p));
}

export const isBigGap = (gap: number | null) => gap !== null && gap >= DISAGREE_AT;

const groupOf = (status: string | null, statuses: StatusDef[]) =>
	status ? statuses.find((s) => s.key === status)?.group : undefined;

/** Planned (want to watch/read/…) */
const wants = (e: CompareEntry, statuses: StatusDef[]) => groupOf(e.status, statuses) === 'planned';

/** Has got somewhere with it: any status that isn't just "planned", or something sealed */
const seen = (e: CompareEntry, statuses: StatusDef[]) => !!e.sealed || (!!e.status && !wants(e, statuses));

/** Every person has it planned (anyone who hasn't tracked it breaks the "everyone") */
export function everyoneWants(item: CompareItem, statuses: StatusDef[]) {
	return item.entries.length > 0 && item.entries.every((e) => wants(e, statuses));
}

export function matchesFilter(
	item: CompareItem,
	filter: CompareFilter,
	people: ComparePerson[],
	statuses: StatusDef[]
): boolean {
	if (filter === 'all') return true;
	if (filter === 'want') return everyoneWants(item, statuses);
	if (filter === 'disagree') return isBigGap(gapOf(item));
	const me = people.findIndex((p) => p.you);
	const mineSeen = me >= 0 && seen(item.entries[me], statuses);
	const othersSeen = item.entries.some((e, i) => i !== me && seen(e, statuses));
	return filter === 'mine' ? mineSeen && !othersSeen : othersSeen && !mineSeen;
}

/** Rating for sorting: highest first, unrated last */
const byRating = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1);
const byTitle = (a: CompareItem, b: CompareItem) =>
	a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });

export function sortCompare(items: CompareItem[], sort: CompareSort, people: ComparePerson[]): CompareItem[] {
	const out = [...items];
	const who = /^person:(\d+)$/.exec(sort);
	const col = who ? people.findIndex((p) => p.id === Number(who[1])) : -1;
	if (sort === 'gap') {
		// No gap (fewer than two ratings) sorts after any gap
		out.sort((a, b) => (gapOf(b) ?? -1) - (gapOf(a) ?? -1) || byTitle(a, b));
	} else if (col >= 0) {
		out.sort((a, b) => byRating(a.entries[col].rating, b.entries[col].rating) || byTitle(a, b));
	} else {
		out.sort(byTitle);
	}
	return out;
}

/** How many items each chip would show (for the numbers on the chips) */
export function filterCounts(items: CompareItem[], people: ComparePerson[], statuses: StatusDef[]) {
	return Object.fromEntries(
		COMPARE_FILTERS.map((f) => [f, items.filter((i) => matchesFilter(i, f, people, statuses)).length])
	) as Record<CompareFilter, number>;
}

export interface CompareSummary {
	/**
	 * Each person's average rating over the list (points out of 10, one decimal), null if they rated
	 * none. `sealed` counts their ratings left out because they are sealed.
	 */
	averages: {
		id: number;
		name: string;
		you: boolean;
		average: number | null;
		rated: number;
		sealed: number;
	}[];
	/**
	 * For each pair: of the items they both rated, how many are within a point of each other.
	 * `sealed`: some items are left out because one of their ratings is sealed.
	 */
	pairs: {
		a: ComparePerson;
		b: ComparePerson;
		shared: number;
		agree: number;
		percent: number | null;
		sealed: boolean;
	}[];
}

export function summarize(items: CompareItem[], people: ComparePerson[]): CompareSummary {
	const averages = people.map((p, col) => {
		const rated = items.flatMap((i) =>
			i.entries[col].rating === null ? [] : [toDisplay(i.entries[col].rating)!]
		);
		const average = rated.length
			? Math.round((rated.reduce((s, n) => s + n, 0) / rated.length) * 10) / 10
			: null;
		const sealed = items.filter((i) => i.entries[col].sealed && i.entries[col].rated).length;
		return { id: p.id, name: p.name, you: p.you, average, rated: rated.length, sealed };
	});
	const pairs: CompareSummary['pairs'] = [];
	for (let x = 0; x < people.length; x++) {
		for (let y = x + 1; y < people.length; y++) {
			let shared = 0;
			let agree = 0;
			let sealed = false;
			const has = (e: CompareEntry) => e.rating !== null || !!(e.sealed && e.rated);
			for (const i of items) {
				const [a, b] = [i.entries[x], i.entries[y]];
				if ((a.sealed || b.sealed) && has(a) && has(b)) sealed = true;
				const ra = i.entries[x].rating;
				const rb = i.entries[y].rating;
				if (ra === null || rb === null) continue;
				shared++;
				if (roundGap(Math.abs(toDisplay(ra)! - toDisplay(rb)!)) <= AGREE_WITHIN) agree++;
			}
			pairs.push({
				a: people[x],
				b: people[y],
				shared,
				agree,
				percent: shared ? Math.round((agree / shared) * 100) : null,
				sealed
			});
		}
	}
	return { averages, pairs };
}
