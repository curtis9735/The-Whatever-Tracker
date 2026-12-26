import { describe, expect, it } from 'vitest';
import { mergeMatches } from './merge-matches';

const from = (provider: string, n: number) =>
	Array.from({ length: n }, (_, i) => ({ provider, id: `${provider}${i}` }));
const ids = (list: { id: string }[]) => list.map((r) => r.id);
const both = ['musicbrainz:album', 'lastfm:album'];

describe('mergeMatches', () => {
	it('puts the backup after the source it backs up, taking turns for 8 places', () => {
		expect(ids(mergeMatches(both, [from('musicbrainz', 8), from('lastfm', 8)]))).toEqual([
			'lastfm0',
			'musicbrainz0',
			'lastfm1',
			'musicbrainz1',
			'lastfm2',
			'musicbrainz2',
			'lastfm3',
			'musicbrainz3'
		]);
	});

	it('gives one source every place when the others found nothing or failed', () => {
		expect(mergeMatches(both, [from('musicbrainz', 8), []])).toEqual(from('musicbrainz', 8));
		expect(mergeMatches(both, [from('musicbrainz', 8)])).toEqual(from('musicbrainz', 8));
	});

	it('fills the places a short source leaves', () => {
		expect(ids(mergeMatches(both, [from('musicbrainz', 8), from('lastfm', 2)]))).toEqual([
			'lastfm0',
			'musicbrainz0',
			'lastfm1',
			'musicbrainz1',
			'musicbrainz2',
			'musicbrainz3',
			'musicbrainz4',
			'musicbrainz5'
		]);
	});

	it('keeps the given order for sources that do not back each other up', () => {
		expect(
			ids(mergeMatches(['tmdb:movie', 'tmdb:tv', 'bgg:boardgame'], [from('tmdb', 2), from('bgg', 1)]))
		).toEqual(['tmdb0', 'bgg0', 'tmdb1']);
	});
});
