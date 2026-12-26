import { describe, expect, it } from 'vitest';
import { cardBadge, importLine, isStuck, stillImporting } from './listenbrainz-card';

const day = () => 'May 1';
const state = (code: string | null, backfilled = false) => ({
	status: code ? ('error' as const) : backfilled ? ('idle' as const) : ('importing' as const),
	error: code ? { code } : null,
	backfilled,
	readBackTo: backfilled ? null : 1
});

describe('ListenBrainz card', () => {
	it.each([
		[null, false, true, false, 'Importing', 'Importing… read back to May 1'],
		['rate', false, true, true, 'Needs a look', 'Import paused, read back to May 1'],
		['unreachable', false, true, true, 'Needs a look', 'Import paused, read back to May 1'],
		['list', false, true, false, 'Needs a list', 'Importing… read back to May 1'],
		['notfound', false, false, true, 'Needs a look', 'Import stopped'],
		[null, true, false, false, 'Up to date', null],
		['rate', true, false, true, 'Needs a look', null],
		['list', true, false, false, 'Needs a list', null]
	])('error %s, backfilled %s', (code, backfilled, importing, stuck, badge, line) => {
		const a = state(code, backfilled);
		expect(stillImporting(a)).toBe(importing);
		expect(isStuck(a)).toBe(stuck);
		expect(cardBadge(a)).toBe(badge);
		expect(importLine(a, day)).toBe(line);
	});
});
