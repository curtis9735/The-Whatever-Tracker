import { describe, expect, it } from 'vitest';
import {
	daysAgoLabel,
	formatDate,
	formatShortDate,
	formatStampDate,
	formatTimestamp,
	formatWeekdayDate
} from './dates';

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

describe('daysAgoLabel', () => {
	const ago = (iso: string) => daysAgoLabel(iso, '2026-10-20');
	it('words the gap by day, week and month', () => {
		const days = [
			'10-21',
			'10-20',
			'10-19',
			'10-18',
			'10-14',
			'10-13',
			'10-07',
			'10-06',
			'09-15',
			'08-22',
			'08-21',
			'07-22',
			'04-20'
		];
		expect(days.map((d) => ago(`2026-${d}`))).toEqual([
			'Today',
			'Today',
			'Yesterday',
			'2 days ago',
			'6 days ago',
			'1 week ago',
			'1 week ago',
			'2 weeks ago',
			'5 weeks ago',
			'8 weeks ago',
			'2 months ago',
			'3 months ago',
			'6 months ago'
		]);
	});
});

describe('stamped dates', () => {
	it('has no commas or dots, and the year only when wanted', () => {
		expect(formatStampDate('2026-12-20')).not.toMatch(/[.,]/);
		expect(formatStampDate('2026-12-20')).toContain('2026');
		expect(formatStampDate('2026-12-20', false)).not.toContain('2026');
		expect(formatStampDate('2026-12-20', false)).toContain('20');
	});
});
