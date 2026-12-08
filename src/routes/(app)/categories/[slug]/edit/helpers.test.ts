import { describe, expect, it } from 'vitest';
import { draftsFrom, hasChoices, localDate, plannedLabelsFor, rolesFrom, sharedPeople } from './helpers';

describe('plannedLabelsFor', () => {
	it('joins planned statuses', () => {
		const s = (label: string, group: string) => ({ label, group });
		expect(plannedLabelsFor([s('Wishlist', 'planned'), s('Owned', 'active')])).toBe('“Wishlist”');
		expect(plannedLabelsFor([s('A', 'planned'), s('B', 'planned'), s('C', 'planned')])).toBe(
			'“A”, “B” or “C”'
		);
		expect(plannedLabelsFor([s(' ', 'planned')])).toBe('');
	});
});

describe('draftsFrom', () => {
	it('fills blanks and ids', () => {
		const [d] = draftsFrom([
			{ id: 3, scope: 'item', type: 'select', label: 'X', unit: null, options: ['a', 'b'], showOnCard: true }
		]);
		expect(d).toMatchObject({ uid: 'f3', unit: '', options: 'a, b', removed: false });
	});
});

describe('small helpers', () => {
	it('rolesFrom maps ids to roles', () => {
		expect(rolesFrom([{ id: 2, role: 'view' }])).toEqual({ 2: 'view' });
	});
	it('hasChoices', () => {
		expect(hasChoices('select')).toBe(true);
		expect(hasChoices('text')).toBe(false);
	});
	it('sharedPeople', () => {
		expect(sharedPeople(1)).toBe('The person');
		expect(sharedPeople(3)).toBe('The 3 people');
	});
	it('localDate pads', () => {
		expect(localDate(new Date(2024, 0, 5).getTime())).toBe('2024-01-05');
	});
});
