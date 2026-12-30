import { describe, expect, it } from 'vitest';
import { isBigGap } from '$lib/compare';
import {
	buildEntries,
	buildHistoryChips,
	buildPeople,
	cappedHints,
	isUrl,
	personLine,
	ratingGap,
	resolveHistoryFilter,
	sealedSentence,
	type Member,
	ownPlace,
	writtenLogs
} from './item-page';

const statuses = [{ key: 'done', label: 'Done' }];
const member = (userId: number, name: string, logs: { id: number; date: string }[], logCount = logs.length) =>
	({
		userId,
		name,
		status: null,
		rating: null,
		favorite: false,
		logCount,
		logs
	}) as unknown as Member;
const myLogs = [
	{ id: 1, date: '2024-01-01' },
	{ id: 2, date: '2024-03-01' }
] as never;

describe('item page helpers', () => {
	it('recognises urls', () => {
		expect(isUrl('https://a.b')).toBe(true);
		expect(isUrl('a.b')).toBe(false);
	});

	it('builds people with the viewer first', () => {
		const people = buildPeople({ status: 'done', rating: 8, favorite: 1 }, 2, [member(5, 'Dev', [])]);
		expect(people.map((p) => p.key)).toEqual(['me', '5']);
		expect(people[0]).toMatchObject({ name: 'You', favorite: true, logCount: 2 });
	});

	it('describes a person', () => {
		const p = { key: 'me', userId: null, name: 'You', status: null, rating: null, favorite: false };
		expect(personLine(statuses, { ...p, logCount: 0 })).toBe('Not tried yet');
		expect(personLine(statuses, { ...p, status: 'done', logCount: 1 })).toBe('Done · 1 log');
		expect(personLine(statuses, { ...p, logCount: 3 })).toBe('3 logs');
	});

	it('describes a sealed person and says who has something sealed', () => {
		const p = { userId: null, status: null, rating: null, favorite: false, logCount: 2, sealed: true };
		const sam = { ...p, key: 's', name: 'Sam', rated: true };
		const alex = { ...p, key: 'a', name: 'Alex', rated: true };
		const kim = { ...p, key: 'k', name: 'Kim', rated: false };
		expect(personLine(statuses, sam)).toBe('Rated it · 2 logs');
		expect(personLine(statuses, kim)).toBe('2 logs');
		expect(sealedSentence([{ ...sam, sealed: false }])).toBeNull();
		expect(sealedSentence([sam])).toBe('Sam has rated this. Rate it to see what they thought.');
		expect(sealedSentence([sam, alex])).toBe(
			'Sam and Alex have rated this. Rate it to see what they thought.'
		);
		expect(sealedSentence([kim])).toBe('Kim has written about this. Rate it to see what they thought.');
	});

	it('rounds the gap, so three points apart counts as far apart', () => {
		const base = { userId: null, name: '', status: null, favorite: false, logCount: 0 };
		const gap = ratingGap([
			{ ...base, key: 'a', rating: 41 },
			{ ...base, key: 'b', rating: 11 }
		]);
		expect(gap).toBe(3);
		expect(isBigGap(gap)).toBe(true);
	});

	it('only gives a gap for exactly two rated people', () => {
		const base = { userId: null, name: '', status: null, favorite: false, logCount: 0 };
		expect(ratingGap([{ ...base, key: 'a', rating: null }])).toBeNull();
		expect(
			ratingGap([
				{ ...base, key: 'a', rating: null },
				{ ...base, key: 'b', rating: 5 }
			])
		).toBeNull();
		const g = ratingGap([
			{ ...base, key: 'a', rating: 4 },
			{ ...base, key: 'b', rating: 8 }
		]);
		expect(g).toBeGreaterThan(0);
	});

	it('builds chips for members with logs and falls back to everyone', () => {
		const members = [member(5, 'Dev', [{ id: 9, date: '2024-02-01' }]), member(6, 'Nope', [])];
		const chips = buildHistoryChips(members);
		expect(chips.map((c) => c.key)).toEqual(['everyone', 'me', '5']);
		expect(resolveHistoryFilter(chips, '5')).toBe('5');
		expect(resolveHistoryFilter(chips, '6')).toBe('everyone');
	});

	it('merges entries newest first and filters by person', () => {
		const members = [member(5, 'Dev', [{ id: 9, date: '2024-02-01' }])];
		const keys = (f: string, shared = true) => buildEntries(myLogs, members, shared, f).map((e) => e.key);
		expect(keys('everyone')).toEqual(['me-2', '5-9', 'me-1']);
		expect(keys('me')).toEqual(['me-2', 'me-1']);
		expect(keys('5')).toEqual(['5-9']);
		expect(keys('everyone', false)).toEqual(['me-2', 'me-1']);
	});

	it('hints when a member list is capped', () => {
		const members = [member(5, 'Dev', [{ id: 9, date: 'x' }], 30)];
		expect(cappedHints(members, 'everyone')).toEqual(['Dev: the latest 1 of 30.']);
		expect(cappedHints(members, 'me')).toEqual([]);
	});
});

describe('game card logs', () => {
	const log = (extra: object) =>
		({
			rating: null,
			notes: null,
			location: 'Home',
			custom: {},
			images: [],
			sealed: false,
			...extra
		}) as unknown as Parameters<typeof ownPlace>[0];

	it('shows a log with only a price or a place of its own', () => {
		const priced = log({ custom: { price_paid: 0 } });
		const elsewhere = log({ location: 'The pub' });
		const plain = log({});
		const blank = log({ location: null });
		const play = { place: 'Home', logs: [priced, elsewhere, plain, blank] };
		const fields = [{ key: 'price_paid' }] as unknown as Parameters<typeof writtenLogs>[1];
		expect(writtenLogs(play, fields)).toEqual([priced, elsewhere]);
		expect(ownPlace(elsewhere, play)).toBe('The pub');
		expect(ownPlace(plain, play)).toBeNull();
		expect(ownPlace(plain, { place: null })).toBe('Home');
	});
});
