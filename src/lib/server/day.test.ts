import { describe, expect, it } from 'vitest';
import { localDay } from './day';
import { todayIso } from './forms';

describe('localDay', () => {
	it('formats a local date with zero padding', () => {
		expect(localDay(new Date(2024, 0, 5, 13, 30))).toBe('2024-01-05');
		expect(localDay(new Date(2024, 11, 31, 23, 59).getTime())).toBe('2024-12-31');
	});
	it('todayIso matches localDay(now)', () => {
		expect(todayIso()).toBe(localDay(Date.now()));
	});
});
