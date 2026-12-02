import { strToU8, zipSync } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-trakt-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { env } = await import('$env/dynamic/private');
const { db, schema } = await import('../db');
const { watchedEpisodes } = await import('../services/episodes');
const { localDay } = await import('../services/items');
const { parseTrakt, resolveTrakt } = await import('./trakt');
const { applyPlan, kindsOf, previewPlan, resolveOptions } = await import('./plan');
const { readUploads } = await import('./zip');
const { ImportError } = await import('./yamtrack');

const matrix = {
	title: 'The Matrix',
	year: 1999,
	ids: { trakt: 481, slug: 'the-matrix-1999', imdb: 'tt0133093', tmdb: 603 }
};
const got = {
	title: 'Game of Thrones',
	year: 2011,
	ids: { trakt: 1390, slug: 'game-of-thrones', tvdb: 121361, imdb: 'tt0944947', tmdb: 1399 }
};
const imdbOnly = { title: 'Imdb Only', year: 2005, ids: { imdb: 'tt7777777' } };
const nameOnly = { title: 'Name Only', year: 2010, ids: {} };
const ep = (season: number, number: number) => ({
	season,
	number,
	title: `E${number}`,
	ids: { trakt: season * 100 + number }
});

const WATCHED = '2021-05-05T12:00:00.000Z';
const WATCHED2 = '2022-06-06T12:00:00.000Z';

const files: Record<string, unknown> = {
	'watched-history-1.json': [
		{ id: 1, watched_at: WATCHED, action: 'watch', type: 'movie', movie: matrix },
		{ id: 2, watched_at: WATCHED2, action: 'watch', type: 'movie', movie: matrix },
		{ id: 3, watched_at: WATCHED, action: 'watch', type: 'episode', episode: ep(1, 1), show: got },
		{ id: 4, watched_at: WATCHED2, action: 'watch', type: 'episode', episode: ep(1, 2), show: got },
		{ id: 5, watched_at: WATCHED, action: 'watch', type: 'movie', movie: imdbOnly },
		{ id: 6, watched_at: WATCHED, action: 'watch', type: 'movie', movie: nameOnly }
	],
	// Aggregates: matrix is already in the history; episodes 1x2 is too, 1x3 is new
	'watched-shows.json': [
		{
			plays: 3,
			last_watched_at: WATCHED2,
			show: got,
			seasons: [
				{
					number: 1,
					episodes: [
						{ number: 2, plays: 1, last_watched_at: WATCHED2 },
						{ number: 3, plays: 1, last_watched_at: WATCHED2 }
					]
				}
			]
		}
	],
	'watched-movies.json': [{ plays: 9, last_watched_at: WATCHED2, movie: matrix }],
	'ratings-movies.json': [{ rated_at: WATCHED, rating: 9, type: 'movie', movie: matrix }],
	'ratings-shows.json': [{ rated_at: WATCHED, rating: 8, type: 'show', show: got }],
	'ratings-episodes.json': [{ rated_at: WATCHED, rating: 3, type: 'episode', episode: ep(1, 1), show: got }],
	'ratings-seasons.json': [
		{ rated_at: WATCHED, rating: 2, type: 'season', season: { number: 1 }, show: got }
	],
	'watchlist.json': [
		{
			rank: 1,
			id: 10,
			listed_at: WATCHED,
			notes: null,
			type: 'movie',
			movie: { title: 'Later', year: 2023, ids: { tmdb: 9100 } }
		},
		{
			rank: 2,
			id: 11,
			listed_at: WATCHED,
			notes: null,
			type: 'show',
			show: { title: 'Later Show', year: 2023, ids: { tmdb: 9200 } }
		}
	],
	'lists-favourites.json': [
		{
			rank: 1,
			id: 12,
			listed_at: WATCHED,
			type: 'movie',
			movie: { title: 'Only On A List', year: 2001, ids: { tmdb: 9300 } }
		}
	],
	'comments.json': [
		{
			type: 'movie',
			comment: { id: 5, comment: 'Whoa.', spoiler: false, review: true, created_at: WATCHED },
			movie: matrix
		}
	],
	'user/settings.json': { user: { username: 'x' } }
};

const zipped = () =>
	zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(JSON.stringify(v))])));
const parsed = () => parseTrakt(readUploads([{ name: 'trakt.zip', bytes: zipped() }]));
const day = (s: string) => localDay(Date.parse(s));

describe('parseTrakt', () => {
	const p = parsed();
	const byTitle = Object.fromEntries(p.titles.map((t) => [t.title, t]));

	it('recognises each file by the fields in it, whatever it is called', () => {
		expect(Object.keys(byTitle).sort()).toEqual([
			'Game of Thrones',
			'Imdb Only',
			'Later',
			'Later Show',
			'Name Only',
			'The Matrix'
		]);
	});

	it('reads movie history as dated plays, and the watched export only for what is missing', () => {
		expect(byTitle['The Matrix'].watches.sort()).toEqual([day(WATCHED), day(WATCHED2)].sort());
		expect(byTitle['The Matrix'].watches).toHaveLength(2);
	});

	it('reads episode history, with episodes the watched export adds', () => {
		const eps = byTitle['Game of Thrones'].episodes.map((e) => `${e.season}x${e.episode}`).sort();
		expect(eps).toEqual(['1x1', '1x2', '1x3']);
	});

	it('reads ratings of movies and shows only, as 1 to 10', () => {
		expect(byTitle['The Matrix'].rating).toBe(90);
		expect(byTitle['Game of Thrones'].rating).toBe(80);
	});

	it('reads the watchlist but not other lists', () => {
		expect(byTitle.Later.watchlist).toBe(true);
		expect(byTitle['Later Show'].watchlist).toBe(true);
		expect(byTitle['Only On A List']).toBeUndefined();
	});

	it('reads comments as notes', () => {
		expect(byTitle['The Matrix'].comments).toEqual(['Whoa.']);
	});

	it('reads loose JSON files, and refuses ones that are not a Trakt export', () => {
		const one = parseTrakt([
			{ name: 'ratings-movies.json', text: JSON.stringify(files['ratings-movies.json']) }
		]);
		expect(one.titles).toHaveLength(1);
		expect(() => parseTrakt([{ name: 'x.json', text: '{"hello":1}' }])).toThrow(ImportError);
		expect(() => parseTrakt([{ name: 'x.json', text: 'not json' }])).toThrow(ImportError);
	});
});

// --- Looking up (mocked TMDB) and writing --------------------------------------------------------

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
let paths: string[] = [];

beforeEach(() => {
	paths = [];
	env.TMDB_API_KEY = 'test-key';
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			const path = url.pathname.replace('/3', '');
			paths.push(path);
			const find = path.match(/^\/find\/(.+)$/);
			if (find) {
				return json(find[1] === 'tt7777777' ? { movie_results: [{ id: 7777 }] } : { movie_results: [] });
			}
			if (path === '/search/movie') {
				return json({
					results:
						url.searchParams.get('query') === 'Name Only'
							? [
									{
										id: 8888,
										title: 'Name Only',
										original_title: 'Name Only',
										release_date: '2010-01-01',
										poster_path: '/n.jpg'
									}
								]
							: []
				});
			}
			const movie = path.match(/^\/movie\/(\d+)$/);
			if (movie) {
				return json({
					id: Number(movie[1]),
					title: `Movie ${movie[1]}`,
					release_date: '2000-01-01',
					poster_path: `/m${movie[1]}.jpg`
				});
			}
			const tv = path.match(/^\/tv\/(\d+)$/);
			if (tv)
				return json({
					id: Number(tv[1]),
					name: `Show ${tv[1]}`,
					first_air_date: '2011-04-17',
					poster_path: `/t${tv[1]}.jpg`
				});
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const newUser = () =>
	db()
		.insert(schema.users)
		.values({ username: `tr${++n}`, displayName: 'u', passwordHash: 'x' })
		.returning()
		.get().id;

describe('resolveTrakt', () => {
	it('uses the TMDB id in the export, then IMDb through /find, then the name', async () => {
		const plan = await resolveTrakt(parsed());
		const by = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		expect(by['The Matrix'].ref).toEqual({ provider: 'tmdb', providerKind: 'movie', providerId: '603' });
		expect(by['The Matrix'].imageUrl).toMatch(/m603\.jpg$/);
		expect(by['Game of Thrones'].ref).toEqual({ provider: 'tmdb', providerKind: 'tv', providerId: '1399' });
		expect(by['Imdb Only'].ref?.providerId).toBe('7777');
		expect(by['Name Only'].ref?.providerId).toBe('8888');
		// The ids in the export were trusted: no search for them
		expect(paths).not.toContain('/find/tt0133093');
	});

	it('still imports with the TMDB ids when TMDB is not set up, and says so', async () => {
		env.TMDB_API_KEY = '';
		const plan = await resolveTrakt(parsed());
		expect(plan.warnings.join(' ')).toMatch(/TMDB/);
		const by = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		expect(by['The Matrix'].ref?.providerId).toBe('603');
		expect(by['The Matrix'].imageUrl).toBeNull();
		expect(by['Imdb Only'].ref).toBeNull();
	});
});

describe('importing a Trakt plan', () => {
	it('adds movies, shows, episodes, ratings and the watchlist, and a second import adds nothing', async () => {
		const userId = newUser();
		const plan = await resolveTrakt(parsed());
		expect(kindsOf(plan).sort()).toEqual(['movie', 'tv']);
		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		const first = await applyPlan(userId, plan, options);
		expect(first.createdLists.sort()).toEqual(['Movies', 'TV Shows']);
		const kind = Object.fromEntries(first.kinds.map((k) => [k.kind, k]));
		expect(kind.movie).toMatchObject({ newItems: 4, logsAdded: 4, ratings: 1, planned: 1, notes: 1 });
		expect(kind.tv).toMatchObject({ newItems: 2, episodesAdded: 3, ratings: 1, planned: 1 });

		const items = db().select().from(schema.items).where(eq(schema.items.userId, userId)).all();
		const matrixItem = items.find((i) => i.providerId === '603')!;
		expect(matrixItem.status).toBe('completed');
		expect(matrixItem.rating).toBe(90);
		// Notes live on logs, not on the item
		expect(matrixItem.notes).toBeNull();
		const logs = db()
			.select()
			.from(schema.itemLogs)
			.where(and(eq(schema.itemLogs.itemId, matrixItem.id), eq(schema.itemLogs.userId, userId)))
			.all();
		expect(logs.map((l) => l.date).sort()).toEqual([day(WATCHED), day(WATCHED2)].sort());
		expect(logs.map((l) => l.notes)).toContain('Whoa.');
		expect(logs.filter((l) => l.rating !== null)).toHaveLength(1);

		const show = items.find((i) => i.providerId === '1399')!;
		expect(show.provider).toBe('tmdb');
		expect(show.providerKind).toBe('tv');
		expect(show.status).toBe('watching');
		expect(show.rating).toBe(80);
		const watched = watchedEpisodes(show.id, userId);
		expect(watched.map((w) => `${w.season}x${w.episode}`).sort()).toEqual(['1x1', '1x2', '1x3']);
		const plays = db()
			.select()
			.from(schema.episodeWatches)
			.where(eq(schema.episodeWatches.itemId, show.id))
			.all();
		expect(plays.find((w) => w.episode === 1)!.watchedAt).toBe(day(WATCHED));

		expect(items.find((i) => i.providerId === '9100')!.status).toBe('planning');
		expect(items.find((i) => i.providerId === '9200')!.status).toBe('planning');
		expect(items.find((i) => i.providerId === '9300')).toBeUndefined();

		// Again, into the lists it made
		const options2 = resolveOptions(userId, kindsOf(plan), {}, false);
		expect(options2.lists.movie).not.toBe('new');
		const again = await applyPlan(userId, plan, options2);
		expect(again.createdLists).toEqual([]);
		const k2 = Object.fromEntries(again.kinds.map((k) => [k.kind, k]));
		expect(k2.movie).toMatchObject({ newItems: 0, logsAdded: 0, ratings: 0, planned: 0, notes: 0 });
		expect(k2.tv).toMatchObject({ newItems: 0, episodesAdded: 0, episodesSkipped: 3 });
		expect(db().select().from(schema.items).where(eq(schema.items.userId, userId)).all()).toHaveLength(
			items.length
		);
		expect(
			db().select().from(schema.episodeWatches).where(eq(schema.episodeWatches.userId, userId)).all()
		).toHaveLength(3);
		const pv = previewPlan(userId, plan);
		expect(pv.kinds.find((k) => k.kind === 'tv')).toMatchObject({ newItems: 0, episodesAdded: 0 });
	});
});
