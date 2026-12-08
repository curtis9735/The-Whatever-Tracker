import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-tracks-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { tracklistOf, titleCase, listenedTracks, tracksOnDay } = await import('./services/tracks');

describe('tracklistOf', () => {
	it('reads track names in order', () => {
		expect(tracklistOf({ tracks: [{ name: 'A' }, { name: 'B', duration: 3 }] })).toEqual(['A', 'B']);
	});

	it('skips blank, missing and non-string names', () => {
		expect(
			tracklistOf({ tracks: [{ name: 'A' }, { name: '  ' }, { name: 5 }, {}, null, 'B', { name: 'C' }] })
		).toEqual(['A', 'C']);
	});

	it('gives nothing for missing or malformed metadata', () => {
		for (const m of [null, undefined, {}, 'x', 3, { tracks: 'A' }, { tracks: {} }])
			expect(tracklistOf(m)).toEqual([]);
	});
});

describe('titleCase', () => {
	it('capitalises each word, including accented and non-Latin letters', () => {
		expect(titleCase('the sound of silence')).toBe('The Sound Of Silence');
		expect(titleCase('éclair  au chocolat')).toBe('Éclair  Au Chocolat');
		expect(titleCase('')).toBe('');
		expect(titleCase('9 to 5')).toBe('9 To 5');
	});
});

describe('with no plays', () => {
	it('lists the tracklist unplayed, or nothing without one', () => {
		const t = listenedTracks(999, 999, { tracks: [{ name: 'A' }, { name: 'A' }, { name: 'B' }] });
		expect(t).toEqual({
			hasTracklist: true,
			tracks: [
				{ name: 'A', plays: 0, last: null },
				{ name: 'A', plays: 0, last: null },
				{ name: 'B', plays: 0, last: null }
			],
			also: []
		});
		expect(listenedTracks(999, 999, null)).toEqual({ hasTracklist: false, tracks: [], also: [] });
		expect(tracksOnDay(999, 999, null, '2024-01-01')).toEqual([]);
	});
});
