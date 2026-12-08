import { describe, expect, it } from 'vitest';
import { formatDate, formatShortDate, formatTimestamp, formatWeekdayDate } from './dates';

describe('dates', () => {
	it('formats a day without shifting it', () => {
		expect(formatDate('2025-10-20')).toMatch(/20/);
		expect(formatDate('2025-10-20')).toMatch(/2025/);
		expect(formatDate('2025-01-01')).toMatch(/2025/);
	});
	it('adds the year to a weekday date only when asked or not this year', () => {
		const y = new Date().getFullYear();
		expect(formatWeekdayDate(`${y}-10-20`, { year: 'auto' })).not.toContain(String(y));
		expect(formatWeekdayDate('2001-10-20', { year: 'auto' })).toContain('2001');
		expect(formatWeekdayDate(`${y}-10-20`, { year: 'always' })).toContain(String(y));
		expect(formatWeekdayDate(`${y}-10-20`)).not.toContain(String(y));
	});
	it('formats a short date, with the year only when asked and not this year', () => {
		const y = new Date().getFullYear();
		expect(formatShortDate('2001-10-20')).not.toContain('2001');
		expect(formatShortDate('2001-10-20')).toMatch(/20/);
		expect(formatShortDate('2001-10-20', { year: 'auto' })).toContain('2001');
		expect(formatShortDate(`${y}-10-20`, { year: 'auto' })).not.toContain(String(y));
	});
	it('formats a timestamp like a date', () => {
		const ms = new Date(2025, 9, 20, 15, 30).getTime();
		expect(formatTimestamp(ms)).toBe(formatDate('2025-10-20'));
	});
});
