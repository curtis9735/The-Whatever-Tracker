import { describe, expect, it } from 'vitest';
import { showPlace } from './setlists';

describe('showPlace', () => {
	it('joins venue and city, skipping what is missing', () => {
		expect(showPlace({ venue: 'Metro', city: 'Chicago' })).toBe('Metro, Chicago');
		expect(showPlace({ venue: 'Metro', city: '' })).toBe('Metro');
		expect(showPlace({ venue: '', city: '' })).toBe('');
	});
});
