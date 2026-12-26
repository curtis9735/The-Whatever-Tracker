import { describe, expect, it } from 'vitest';
import {
	everyoneWants,
	filterCounts,
	gapOf,
	matchesFilter,
	parseCompareFilter,
	parseCompareSort,
	sortCompare,
	summarize,
	type CompareItem,
	type ComparePerson
} from './compare';
import type { StatusDef } from './types';

const statuses: StatusDef[] = [
	{ key: 'want', label: 'Want to watch', group: 'planned' },
	{ key: 'done', label: 'Watched', group: 'done' },
	{ key: 'drop', label: 'Dropped', group: 'dropped' }
];
const people: ComparePerson[] = [
	{ id: 1, name: 'Dan', you: true },
	{ id: 2, name: 'Sam', you: false },
	{ id: 3, name: 'Alex', you: false }
];
const none = { status: null, rating: null };
const e = (status: string | null, rating: number | null = null) => ({ status, rating });
const item = (id: number, title: string, ...entries: CompareItem['entries']): CompareItem => ({
	id,
	title,
	entries
});

describe('gap', () => {
	it('is highest minus lowest, only with two or more ratings', () => {
		expect(gapOf(item(1, 'a', e('done', 90), e('done', 50), none))).toBe(4);
		expect(gapOf(item(1, 'a', e('done', 90), none, none))).toBeNull();
		expect(gapOf(item(1, 'a', none, none, none))).toBeNull();
		expect(gapOf(item(1, 'a', e('done', 70), e('done', 80), e('done', 70)))).toBe(1);
	});
});

describe('sealed entries', () => {
	const sealed = { status: null, rating: null, sealed: true, rated: true };
	const one = item(1, 'b', none, sealed, e('done', 80));
	const two = item(2, 'a', none, e('done', 40), none);

	it('counts as tried, not as wanted, and stays out of the gap', () => {
		expect(matchesFilter(one, 'theirs', people, statuses)).toBe(true);
		expect(everyoneWants(item(3, 'c', e('want'), sealed), statuses)).toBe(false);
		expect(gapOf(one)).toBeNull();
	});

	it('sorts with the unrated and is left out of averages and pairs', () => {
		expect(sortCompare([one, two], 'person:2', people).map((i) => i.id)).toEqual([2, 1]);
		const s = summarize([one, two], people);
		expect(s.averages[1]).toMatchObject({ average: 4, rated: 1, sealed: 1 });
		expect(s.pairs.find((p) => p.a.id === 2 && p.b.id === 3)).toMatchObject({ shared: 0, sealed: true });
		expect(s.pairs.find((p) => p.a.id === 1 && p.b.id === 2)).toMatchObject({ sealed: false });
	});
});

describe('filters', () => {
	const all = item(1, 'All want', e('want'), e('want'), e('want'));
	const oneMissing = item(2, 'Sam has not tracked', e('want'), none, e('want'));
	const mine = item(3, 'Only me', e('done', 80), none, e('want'));
	const theirs = item(4, 'Only Sam', none, e('done', 60), none);
	const dropped = item(5, 'Dropped', e('done', 70), e('drop'), none);
	const split = item(6, 'Split', e('done', 90), e('done', 50), none);

	it('everyone wants: every person has it planned', () => {
		expect(everyoneWants(all, statuses)).toBe(true);
		expect(everyoneWants(oneMissing, statuses)).toBe(false);
		expect(matchesFilter(mine, 'want', people, statuses)).toBe(false);
	});

	it("only I've seen / only they've seen", () => {
		expect(matchesFilter(mine, 'mine', people, statuses)).toBe(true);
		expect(matchesFilter(theirs, 'mine', people, statuses)).toBe(false);
		expect(matchesFilter(theirs, 'theirs', people, statuses)).toBe(true);
		expect(matchesFilter(mine, 'theirs', people, statuses)).toBe(false);
		// Both have got somewhere with it (one dropped it): neither
		expect(matchesFilter(dropped, 'mine', people, statuses)).toBe(false);
		expect(matchesFilter(dropped, 'theirs', people, statuses)).toBe(false);
		// Only planned doesn't count as seen
		expect(matchesFilter(all, 'mine', people, statuses)).toBe(false);
	});

	it('we disagree: a gap of 3 or more', () => {
		expect(matchesFilter(split, 'disagree', people, statuses)).toBe(true);
		expect(matchesFilter(item(7, 'x', e('done', 80), e('done', 60)), 'disagree', people, statuses)).toBe(
			false
		);
		expect(matchesFilter(item(7, 'x', e('done', 80), e('done', 50)), 'disagree', people, statuses)).toBe(
			true
		);
	});

	it('counts each chip', () => {
		const c = filterCounts([all, oneMissing, mine, theirs, dropped, split], people, statuses);
		expect(c).toEqual({ all: 6, want: 1, mine: 1, theirs: 1, disagree: 1 });
	});

	it('parses unknown filters as all', () => {
		expect(parseCompareFilter('disagree')).toBe('disagree');
		expect(parseCompareFilter('x')).toBe('all');
	});
});

describe('sort', () => {
	const a = item(1, 'Beta', e('done', 90), e('done', 80), none);
	const b = item(2, 'alpha', e('done', 50), e('done', 90), none);
	const c = item(3, 'Gamma', none, none, none);

	it('by title ignoring case', () => {
		expect(sortCompare([a, b, c], 'title', people).map((i) => i.id)).toEqual([2, 1, 3]);
	});
	it('by biggest gap, items without one last', () => {
		expect(sortCompare([a, c, b], 'gap', people).map((i) => i.id)).toEqual([2, 1, 3]);
	});
	it("by one person's rating, unrated last", () => {
		expect(sortCompare([c, b, a], 'person:1', people).map((i) => i.id)).toEqual([1, 2, 3]);
		expect(sortCompare([c, a, b], 'person:2', people).map((i) => i.id)).toEqual([2, 1, 3]);
	});
	it('only accepts people on the list', () => {
		expect(parseCompareSort('person:2', people)).toBe('person:2');
		expect(parseCompareSort('person:9', people)).toBe('title');
		expect(parseCompareSort('gap', people)).toBe('gap');
		expect(parseCompareSort(null, people)).toBe('title');
	});
});

describe('summary', () => {
	const items = [
		item(1, 'a', e('done', 90), e('done', 80), none),
		item(2, 'b', e('done', 50), e('done', 90), e('done', 50)),
		item(3, 'c', e('done', 70), e('done', 70), none),
		item(4, 'd', none, e('done', 60), e('done', 70))
	];
	it('averages and pair agreement', () => {
		const s = summarize(items, people);
		expect(s.averages.map((a) => a.average)).toEqual([7, 7.5, 6]);
		expect(s.averages.map((a) => a.rated)).toEqual([3, 4, 2]);
		const [youSam, youAlex, samAlex] = s.pairs;
		expect(youSam).toMatchObject({ shared: 3, agree: 2, percent: 67 });
		expect(youAlex).toMatchObject({ shared: 1, agree: 1, percent: 100 });
		expect(samAlex).toMatchObject({ shared: 2, agree: 1, percent: 50 });
	});
	it('has no percentage with nothing shared', () => {
		const s = summarize([item(1, 'a', e('done', 90), none, none)], people);
		expect(s.pairs.every((p) => p.percent === null)).toBe(true);
		expect(s.averages[1].average).toBeNull();
	});
});
