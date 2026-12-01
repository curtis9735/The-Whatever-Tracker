import { describe, expect, it } from 'vitest';
import { parseListView, resolveListView, usableView } from './list-view';

describe('list view', () => {
	it('parses only known views', () => {
		expect(parseListView('list')).toBe('list');
		expect(parseListView('shows')).toBe('shows');
		expect(parseListView('table')).toBeNull();
		expect(parseListView(null)).toBeNull();
	});

	it('falls back to the grid for "shows" outside concert lists', () => {
		expect(usableView('shows', false)).toBe('grid');
		expect(usableView('shows', true)).toBe('shows');
		expect(usableView(null, true)).toBe('grid');
	});

	it("uses the person's default when there's no view param, and the param when there is", () => {
		expect(resolveListView(null, 'list', false)).toBe('list');
		expect(resolveListView('', 'list', false)).toBe('list');
		expect(resolveListView('grid', 'list', false)).toBe('grid');
		expect(resolveListView('list', 'grid', false)).toBe('list');
		expect(resolveListView('shows', 'grid', true)).toBe('shows');
		expect(resolveListView(null, 'shows', true)).toBe('shows');
	});

	it('ignores "shows" on a list that is not a concert list', () => {
		expect(resolveListView('shows', 'list', false)).toBe('list');
		expect(resolveListView(null, 'shows', false)).toBe('grid');
	});

	it('"compare" only counts on a shared list, and falls back to the grid otherwise', () => {
		expect(parseListView('compare')).toBe('compare');
		expect(resolveListView('compare', 'grid', false, true)).toBe('compare');
		expect(resolveListView(null, 'compare', false, true)).toBe('compare');
		expect(resolveListView('compare', 'list', false)).toBe('list');
		expect(resolveListView(null, 'compare', false)).toBe('grid');
		expect(usableView('compare', true, false)).toBe('grid');
		expect(usableView('compare', true, true)).toBe('compare');
	});

	it('ignores view params that are not views', () => {
		expect(resolveListView('nonsense', 'list', false)).toBe('list');
		expect(resolveListView(null, 'nonsense', true)).toBe('grid');
	});
});
