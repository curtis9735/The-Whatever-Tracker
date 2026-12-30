import { describe, expect, it } from 'vitest';
import type { ReviewTitle } from '$lib/import/job-types';
import { addsText, filterTitles, reviewTotals } from './review';

const row = (key: string, over: Partial<ReviewTitle> = {}): ReviewTitle => ({
	key,
	kind: 'movie',
	title: key,
	year: null,
	imageUrl: null,
	sourceTitle: key,
	firstDate: null,
	lastDate: null,
	outcome: 'new',
	logsAdded: 0,
	logsSkipped: 0,
	episodesAdded: 0,
	episodesSkipped: 0,
	...over
});

describe('reviewTotals', () => {
	const rows = [
		row('a', { logsAdded: 2 }),
		row('b', { outcome: 'updated', episodesAdded: 3, episodesSkipped: 1 }),
		row('c', { outcome: 'unchanged', logsSkipped: 1 })
	];

	it('sums every title when all are ticked', () => {
		expect(reviewTotals(rows, new Set())).toEqual({
			items: 3,
			newItems: 1,
			existingItems: 2,
			updatedItems: 1,
			logsAdded: 2,
			logsSkipped: 1,
			episodesAdded: 3,
			episodesSkipped: 1
		});
	});

	it('leaves unticked titles out', () => {
		expect(reviewTotals(rows, new Set(['a', 'b']))).toMatchObject({
			items: 1,
			newItems: 0,
			existingItems: 1,
			updatedItems: 0,
			logsAdded: 0,
			episodesAdded: 0
		});
	});
});

describe('addsText', () => {
	it('says what is added', () => {
		expect(addsText(row('a', { episodesAdded: 3 }))).toBe('3 episodes');
		expect(addsText(row('a', { logsAdded: 1 }))).toBe('1 log');
		expect(addsText(row('a', { outcome: 'unchanged' }))).toBe('Already here');
		expect(addsText(row('a', { outcome: 'updated' }))).toBe('Status change');
	});
});

describe('filterTitles', () => {
	const rows = [row('Amélie'), row('Heat', { sourceTitle: 'Heat: Director’s Cut' })];

	it('matches the title or the name in the export, ignoring case and accents', () => {
		expect(filterTitles(rows, ' amelie ')).toEqual([rows[0]]);
		expect(filterTitles(rows, 'director')).toEqual([rows[1]]);
		expect(filterTitles(rows, '')).toBe(rows);
	});
});
