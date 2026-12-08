import { describe, expect, it } from 'vitest';
import { formatLength, runtimeFromFacts, timeLeft, watchKindOf, watchLabel, watchProgress } from './watching';

const MIN = 60_000;

describe('formatLength', () => {
	it('shows minutes under an hour', () => {
		expect(formatLength(45 * MIN)).toBe('45 min');
		expect(formatLength(MIN)).toBe('1 min');
	});
	it('rounds up to the next minute', () => {
		expect(formatLength(44 * MIN + 1)).toBe('45 min');
	});
	it('shows hours and minutes', () => {
		expect(formatLength(133 * MIN)).toBe('2h 13m');
		expect(formatLength(120 * MIN)).toBe('2h');
		expect(formatLength(60 * MIN)).toBe('1h');
	});
	it('handles the edges', () => {
		expect(formatLength(0)).toBe('0 min');
		expect(formatLength(-5)).toBe('0 min');
		expect(formatLength(30_000)).toBe('Less than a minute');
	});
});

describe('timeLeft and watchProgress', () => {
	const run = { durationMs: 100 * MIN, endsAt: 1_000 * MIN, pausedAt: null };

	it('counts down to the end and never goes below zero', () => {
		expect(timeLeft(run, 950 * MIN)).toBe(50 * MIN);
		expect(timeLeft(run, 2_000 * MIN)).toBe(0);
	});
	it('keeps what was left when paused', () => {
		const paused = { ...run, pausedAt: 940 * MIN };
		expect(timeLeft(paused, 990 * MIN)).toBe(60 * MIN);
	});
	it('reports progress from 0 to 1', () => {
		expect(watchProgress(run, 900 * MIN)).toBe(0);
		expect(watchProgress(run, 950 * MIN)).toBe(0.5);
		expect(watchProgress(run, 1_000 * MIN)).toBe(1);
		expect(watchProgress(run, 500 * MIN)).toBe(0);
		expect(watchProgress(run, 2_000 * MIN)).toBe(1);
	});
	it('treats a zero-length run as done', () => {
		expect(watchProgress({ ...run, durationMs: 0 }, 0)).toBe(1);
	});
});

describe('watchLabel', () => {
	it('labels episodes and specials, and not movies', () => {
		expect(watchLabel({ kind: 'episode', season: 2, episode: 5, episodeTitle: 'Pilot' })).toBe(
			'S2 E5 · Pilot'
		);
		expect(watchLabel({ kind: 'episode', season: 2, episode: 5, episodeTitle: null })).toBe('S2 E5');
		expect(watchLabel({ kind: 'episode', season: 0, episode: 3, episodeTitle: null })).toBe('Special 3');
		expect(watchLabel({ kind: 'movie', season: null, episode: null, episodeTitle: null })).toBeNull();
		expect(watchLabel({ kind: 'episode', season: null, episode: null, episodeTitle: null })).toBeNull();
	});
});

describe('runtimeFromFacts', () => {
	const facts = (value: string) => [{ label: 'Runtime', value }];
	it('reads hours and minutes', () => {
		expect(runtimeFromFacts(facts('2h 13m'))).toBe(133);
		expect(runtimeFromFacts(facts('45m'))).toBe(45);
		expect(runtimeFromFacts(facts('2h'))).toBe(120);
	});
	it('gives null when it cannot tell', () => {
		expect(runtimeFromFacts(null)).toBeNull();
		expect(runtimeFromFacts([])).toBeNull();
		expect(runtimeFromFacts(facts('soon'))).toBeNull();
		expect(runtimeFromFacts(facts('0m'))).toBeNull();
		expect(runtimeFromFacts([{ label: 'Year', value: '2h' }])).toBeNull();
	});
});

describe('watchKindOf', () => {
	it('only offers TMDB movies and shows', () => {
		const base = { provider: 'tmdb', providerKind: 'movie', providerId: '603' };
		expect(watchKindOf(base)).toBe('movie');
		expect(watchKindOf({ ...base, providerKind: 'tv' })).toBe('episode');
		expect(watchKindOf({ ...base, providerKind: 'person' })).toBeNull();
		expect(watchKindOf({ ...base, provider: 'openlibrary' })).toBeNull();
		expect(watchKindOf({ ...base, providerId: 'abc' })).toBeNull();
		expect(watchKindOf({ ...base, providerId: null })).toBeNull();
	});
});
