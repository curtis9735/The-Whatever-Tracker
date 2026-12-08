import { describe, expect, it } from 'vitest';
import {
	TtlCache,
	errorMessage,
	isSharedUrl,
	parseEpisodeList,
	parseSeasonView,
	parseShowGuide,
	pickEpisode,
	selectableEpisodes,
	selectableSeasons
} from './episode-data';

const ep = (number: number, aired: boolean) => ({ number, name: null, airDate: null, aired });

describe('selectableEpisodes', () => {
	const list = [ep(1, true), ep(2, true), ep(3, false)];
	it('keeps only aired episodes when asked', () => {
		expect(selectableEpisodes(list, true).map((e) => e.number)).toEqual([1, 2]);
	});
	it('keeps all of them otherwise', () => {
		expect(selectableEpisodes(list, false)).toBe(list);
	});
});

describe('selectableSeasons', () => {
	const seasons = [
		{ number: 1, aired: 3, episodeCount: 3 },
		{ number: 2, aired: 0, episodeCount: 8 },
		{ number: 3, aired: 0, episodeCount: 0 }
	];
	it('needs an aired episode when aired-only', () => {
		expect(selectableSeasons(seasons, true).map((s) => s.number)).toEqual([1]);
	});
	it('needs any listed episode otherwise', () => {
		expect(selectableSeasons(seasons, false).map((s) => s.number)).toEqual([1, 2]);
	});
});

describe('pickEpisode', () => {
	const offered = [{ number: 4 }, { number: 5 }];
	it('keeps an episode that is on offer', () => {
		expect(pickEpisode(offered, 5, false)).toBe(5);
	});
	it('falls back to the first one', () => {
		expect(pickEpisode(offered, 9, false)).toBe(4);
		expect(pickEpisode(offered, null, false)).toBe(4);
	});
	it('keeps what the form started with even when it is not listed', () => {
		expect(pickEpisode(offered, 9, true)).toBe(9);
	});
	it('has nothing to pick from an empty list', () => {
		expect(pickEpisode([], 3, false)).toBeNull();
	});
});

describe('parsers', () => {
	it('reads a season view and defaults the unlisted plays', () => {
		const v = parseSeasonView({ ok: true, episodes: [ep(1, true)] });
		expect(v.episodes).toHaveLength(1);
		expect(v.unlisted).toEqual([]);
	});
	it('accepts a failed season view that still has plays', () => {
		const v = parseSeasonView({ ok: false, error: 'No', episodes: [], unlisted: [{ number: 2, plays: [] }] });
		expect(v.ok).toBe(false);
		expect(v.unlisted).toHaveLength(1);
	});
	it('rejects things that are not a season', () => {
		expect(() => parseSeasonView(null)).toThrow();
		expect(() => parseSeasonView({ message: 'x' })).toThrow();
		expect(() => parseEpisodeList({ episodes: 'x' })).toThrow();
	});
	it('reads an episode list', () => {
		expect(parseEpisodeList({ episodes: [ep(1, true)] })).toHaveLength(1);
	});
	it('treats a failed answer with no episodes as a failure, but not one with plays', () => {
		expect(() => parseEpisodeList({ ok: false, episodes: [] })).toThrow();
		expect(parseEpisodeList({ ok: false, episodes: [ep(1, true)] })).toHaveLength(1);
	});
	it('reads a show guide', () => {
		expect(parseShowGuide({ ended: false, lastAired: null, seasons: [] }).seasons).toEqual([]);
		expect(() => parseShowGuide({ message: 'TMDB down' })).toThrow();
		expect(() => parseShowGuide(undefined)).toThrow();
	});
	it('picks up the server message', () => {
		expect(errorMessage({ message: 'TMDB rejected the API key' })).toBe('TMDB rejected the API key');
		expect(errorMessage({})).toBeNull();
		expect(errorMessage(null)).toBeNull();
	});
});

describe('isSharedUrl', () => {
	it('is only the TMDB-only endpoint', () => {
		expect(isSharedUrl('/api/tv/1396?season=2')).toBe(true);
		expect(isSharedUrl('/items/35/episodes?season=2')).toBe(false);
	});
});

describe('TtlCache', () => {
	it('answers until the time is up', () => {
		let t = 1000;
		const c = new TtlCache<string>(100, () => t);
		c.set('a', 'A');
		t = 1099;
		expect(c.get('a')).toBe('A');
		t = 1100;
		expect(c.get('a')).toBeUndefined();
	});
	it('forgets entries on delete and clear', () => {
		const c = new TtlCache<number>(1000);
		c.set('a', 1);
		c.set('b', 2);
		c.delete('a');
		expect(c.get('a')).toBeUndefined();
		c.clear();
		expect(c.get('b')).toBeUndefined();
	});
	it('refreshes an entry that is set again', () => {
		let t = 0;
		const c = new TtlCache<number>(100, () => t);
		c.set('a', 1);
		t = 90;
		c.set('a', 2);
		t = 150;
		expect(c.get('a')).toBe(2);
	});
	it('drops the oldest entry past its size', () => {
		const c = new TtlCache<number>(1000, Date.now, 2);
		c.set('a', 1);
		c.set('b', 2);
		c.set('c', 3);
		expect(c.get('a')).toBeUndefined();
		expect(c.get('b')).toBe(2);
		expect(c.get('c')).toBe(3);
	});
});
