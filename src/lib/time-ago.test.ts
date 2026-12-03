import { describe, expect, it } from 'vitest';
import { ago, eventTime } from './time-ago';

const NOW = Date.UTC(2026, 5, 10, 12, 0, 0);
const min = 60_000;

describe('ago', () => {
	it('says just now under a minute, and for the future', () => {
		expect(ago(NOW - 20_000, NOW)).toBe('just now');
		expect(ago(NOW + 5 * min, NOW)).toBe('just now');
	});
	it('uses minutes, hours and days', () => {
		expect(ago(NOW - 12 * min, NOW)).toBe('12 min ago');
		expect(ago(NOW - 3 * 60 * min, NOW)).toBe('3 h ago');
		expect(ago(NOW - 2 * 24 * 60 * min, NOW)).toBe('2 d ago');
	});
});

describe('eventTime', () => {
	it('stays relative for recent events', () => {
		expect(eventTime(NOW - 5 * 60 * min, NOW)).toBe('5 h ago');
	});
	it('switches to a date after two days', () => {
		const at = NOW - 5 * 24 * 60 * min;
		expect(eventTime(at, NOW)).toBe(new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' }));
	});
});
