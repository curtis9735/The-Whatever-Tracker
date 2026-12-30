import { describe, expect, it } from 'vitest';
import { keepRemovedFields } from './fields';

describe('editing a log after a field was removed from its list', () => {
	const defs = [{ key: 'with' }, { key: 'opener' }];

	it("keeps the removed field's value", () => {
		expect(keepRemovedFields({ price_paid: 12.5, with: 'Sam' }, defs, { with: 'Alex' })).toEqual({
			price_paid: 12.5,
			with: 'Alex'
		});
	});

	it('still clears a field the list has', () => {
		expect(keepRemovedFields({ with: 'Sam', opener: 'Band' }, defs, { opener: 'Band' })).toEqual({
			opener: 'Band'
		});
	});
});
