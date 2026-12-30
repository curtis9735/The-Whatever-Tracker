import { strToU8, zipSync } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-nf-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { env } = await import('$env/dynamic/private');
const { db, rawDb, schema } = await import('../db');
const { createCategoryFromTemplate } = await import('../services/categories');
const { parseNetflix, resolveNetflix } = await import('./netflix');
const { applyPlan, kindsOf, previewPlan, realDay, resolveOptions, selectFromPlan } = await import('./plan');
const { jobStatus, startApply, startUpload } = await import('./jobs');
const { getSource } = await import('./sources');
const { readUploads } = await import('./zip');
const { ImportError } = await import('./yamtrack');

// --- A made-up TMDB -------------------------------------------------------------------------------

const movies: [id: number, title: string, year: number][] = [
	[1, 'Love Hard', 2021],
	[2, 'Mission: Impossible - Fallout', 2018],
	[3, 'Twin Movie', 2025],
	[4, 'Twin Movie', 2010],
	[5, 'Unknown Number: The High School Catfish', 2025],
	[6, 'John Mulaney: Baby J', 2023],
	[7, 'John Mulaney: Kid Gorgeous at Radio City', 2018],
	[8, 'Michael McIntyre: Showman', 2020],
	[9, 'Tomorrow Film', 2030]
];

interface FakeShow {
	id: number;
	name: string;
	/** Searches that turn this show up besides its own name */
	also?: string[];
	/** Season number: its name and episode names */
	seasons: Record<number, [string, string[]]>;
}

const one = (...episodes: string[]): FakeShow['seasons'] => ({ 1: ['Season 1', episodes] });

const shows: FakeShow[] = [
	{
		id: 100,
		name: 'Stranger Things',
		seasons: {
			1: ['Stranger Things', ['Chapter One: The Vanishing of Will Byers']],
			2: ['Stranger Things 2', ['Chapter One: MADMAX', 'Chapter Five: Dig Dug']],
			3: ['Stranger Things 3', ['Chapter One: Suzie, Do You Copy?']]
		}
	},
	{ id: 101, name: 'The Crown', seasons: one('Wolferton Splash', 'Hyde Park Corner') },
	{ id: 102, name: 'Love, Death & Robots', seasons: one("Sonnie's Edge", 'Zima Blue') },
	{ id: 103, name: 'Unbelievable', seasons: one('Episode 1', 'Episode 2', 'Episode 3') },
	{
		id: 104,
		name: 'Avatar: The Last Airbender',
		seasons: { 1: ['Book One: Water', ['The Boy in the Iceberg', 'The Warriors of Kyoshi']] }
	},
	{
		id: 105,
		name: 'Gilmore Girls',
		seasons: { 1: ['Season 1', ['Pilot', 'The Lorelais’ First Day']], 2: ['Season 2', ['Sadie, Sadie']] }
	},
	// Two shows of one name: the more popular one doesn't have the episodes
	{ id: 106, name: 'Dexter', seasons: one('Something Else') },
	{
		id: 107,
		name: 'Dexter',
		seasons: { 1: ['Season 1', ['Dexter', 'Crocodile']], 2: ['Season 2', ["It's Alive!"]] }
	},
	{ id: 108, name: 'Crazy Ex-Girlfriend', seasons: one('Josh Just Happens to Live Here!') },
	{ id: 109, name: 'Guillermo del Toro’s Cabinet of Curiosities', seasons: one('Lot 36') },
	{
		id: 110,
		name: 'How to Get Away with Murder',
		seasons: { 1: ['Season 1', ['Pilot']], 2: ['Season 2', ['Pilot']] }
	},
	{ id: 111, name: 'Physical: 100', seasons: one('The Pecking Order') },
	{ id: 112, name: 'Conversations with a Killer: The John Wayne Gacy Tapes', seasons: one('Sane Enough') },
	{ id: 113, name: 'Blown Away', seasons: { 3: ['Season 3', ['Hot Shop']] } },
	{ id: 114, name: 'Blown Away: Christmas', seasons: one('Festive Food') },
	{
		id: 115,
		name: 'Love Is Blind',
		seasons: {
			2: ['Season 2', ['The Pods Are Open!']],
			3: ['Season 3', ['Soulmates and Blank Slates']],
			6: ['Season 6', ['Love Is Blind']]
		}
	},
	{
		id: 116,
		name: 'Pokémon',
		also: ['Pokémon The Series', 'Monsters The Series'],
		seasons: {
			1: ['Indigo League', ['Pokémon - I Choose You!', 'Pokémon Emergency!', 'Ash Catches a Pokémon']]
		}
	},
	{
		id: 117,
		name: 'All That',
		seasons: { 1: ['Season 1', ['First']], 3: ['Season 3', ['Guest Stars', 'More Guests']] }
	},
	{ id: 118, name: 'Wild Wild Country', seasons: one('The Ranch', 'The Vote') },
	{
		id: 119,
		name: "Zoë's Playlist & Friends",
		// TMDB's own search copes with these differences
		also: ['Zoe’s Playlist and Friends'],
		seasons: one('Zoë’s Extraordinary Dad', 'Salt & Pepper', 'Glee / Glum...', 'The Big One*')
	},
	{ id: 120, name: 'Unbreakable Kimmy Schmidt', seasons: one('Kimmy Is Very Rich!', 'Kimmy Goes Outside!') },
	{
		id: 121,
		name: 'Twice',
		seasons: { 1: ['Season 1', ['Reunion']], 2: ['Season 2', ['Reunion', 'Later On']] }
	},
	// A show sharing a comedian's name, without the specials
	{ id: 122, name: 'John Mulaney', seasons: one('Sack Lunch') },
	{ id: 123, name: 'The Bus Show', seasons: one('For Lunch', 'Cats Versus Dogs') }
];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
let calls: string[] = [];

beforeEach(() => {
	calls = [];
	env.TMDB_API_KEY = 'test-key';
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			const path = url.pathname.replace('/3', '');
			const query = url.searchParams.get('query') ?? '';
			calls.push(query ? `${path}?${query}` : path);
			if (path === '/search/movie') {
				return json({
					results: movies
						.filter((m) => same(m[1], query))
						.map(([id, title, year]) => ({
							id,
							title,
							release_date: `${year}-01-01`,
							poster_path: `/m${id}.jpg`
						}))
				});
			}
			if (path === '/search/tv') {
				return json({
					results: shows
						.filter((s) =>
							[s.name, ...(s.also ?? [])].some((n) => same(n.replace(/’/g, "'"), query.replace(/’/g, "'")))
						)
						.map((s) => ({
							id: s.id,
							name: s.name,
							first_air_date: '2015-01-01',
							poster_path: `/t${s.id}.jpg`
						}))
				});
			}
			const season = path.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
			if (season) {
				const found = shows.find((s) => s.id === Number(season[1]))?.seasons[Number(season[2])];
				if (!found) return new Response('{}', { status: 404 });
				return json({
					season_number: Number(season[2]),
					episodes: found[1].map((name, i) => ({
						name,
						season_number: Number(season[2]),
						episode_number: i + 1
					}))
				});
			}
			const tv = path.match(/^\/tv\/(\d+)$/);
			const show = tv && shows.find((s) => s.id === Number(tv[1]));
			if (show) {
				return json({
					status: 'Ended',
					seasons: Object.entries(show.seasons).map(([n, [name, eps]]) => ({
						season_number: Number(n),
						name,
						episode_count: eps.length
					}))
				});
			}
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

// --- Helpers --------------------------------------------------------------------------------------

const csv = (rows: [string, string][]) =>
	['Title,Date', ...rows.map(([t, d]) => `"${t}","${d}"`)].join('\n') + '\n';
const parseText = (text: string) => parseNetflix([{ name: 'NetflixViewingHistory.csv', text }]);
const parseRows = (rows: [string, string][]) => parseText(csv(rows));
const planFor = (titles: (string | [string, string])[]) =>
	resolveNetflix(parseRows(titles.map((t) => (typeof t === 'string' ? [t, '5/20/22'] : t))));

type Plan = Awaited<ReturnType<typeof planFor>>;
const show = (plan: Plan, id: number) => plan.items.find((i) => i.key === `tv:${id}`);
const episodes = (plan: Plan, id: number) =>
	(show(plan, id)?.episodes ?? []).map((e) => `${e.season}x${e.episode}`).sort();
const unmatched = (plan: Plan) => plan.unmatchedEpisodes!.map((e) => e.title).sort();
const movieIds = (plan: Plan) =>
	plan.items
		.filter((i) => i.kind === 'movie')
		.map((i) => i.ref?.providerId ?? i.sourceTitle)
		.sort();

let n = 0;
const newUser = () =>
	db()
		.insert(schema.users)
		.values({ username: `nf${++n}`, displayName: 'u', passwordHash: 'x' })
		.returning()
		.get().id;

const itemsOf = (userId: number) =>
	db().select().from(schema.items).where(eq(schema.items.userId, userId)).all();
const logsOf = (userId: number) =>
	db().select().from(schema.itemLogs).where(eq(schema.itemLogs.userId, userId)).all();
const watchesOf = (userId: number) =>
	db().select().from(schema.episodeWatches).where(eq(schema.episodeWatches.userId, userId)).all();
const run = (userId: number, plan: Plan) =>
	applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, false));

const SAMPLE: [string, string][] = [
	['Love Hard', '11/7/21'],
	['Mission: Impossible - Fallout', '4/4/21'],
	['Avatar: The Last Airbender: Book 1: The Warriors of Kyoshi', '6/1/20'],
	['The Crown: Season 1: Wolferton Splash', '1/2/20'],
	['Unbelievable: Limited Series: Episode 1', '9/14/19'],
	['Stranger Things: Stranger Things 3: Chapter One: Suzie, Do You Copy?', '7/5/19'],
	['Love, Death & Robots: Volume 1: ZIMA BLUE', '3/16/19']
];

// --- Reading the file -----------------------------------------------------------------------------

describe('parseNetflix', () => {
	it('reads titles and month-first dates, with a BOM, alone or zipped', () => {
		const text = '﻿' + csv(SAMPLE);
		const rows = parseText(text).rows;
		expect(rows).toHaveLength(SAMPLE.length);
		expect(rows[0]).toEqual({ title: 'Love Hard', date: '2021-11-07' });
		const zip = zipSync({ 'NetflixViewingHistory.csv': strToU8(text) });
		expect(parseNetflix(readUploads([{ name: 'n.zip', bytes: zip }])).rows).toEqual(rows);
	});

	it('works out the day and month order once for the whole file', () => {
		const dates = (...values: string[]) =>
			parseRows(values.map((v, i) => [`T${i}`, v])).rows.map((r) => r.date);
		expect(dates('3/4/22', '1/13/22')).toEqual(['2022-03-04', '2022-01-13']);
		expect(dates('3/4/22', '13/1/22')).toEqual(['2022-04-03', '2022-01-13']);
		expect(dates('3.4.2022', '1.2.2022')).toEqual(['2022-04-03', '2022-02-01']);
		expect(dates('2022-03-04')).toEqual(['2022-03-04']);
		// Neither number is over 12: the order that keeps the file newest first
		expect(dates('1/3/22', '5/2/22')).toEqual(['2022-03-01', '2022-02-05']);
		expect(dates('3/1/22', '2/5/22')).toEqual(['2022-03-01', '2022-02-05']);
		expect(dates('3/4/22')).toEqual(['2022-03-04']);
	});

	it('leaves out and counts rows it cannot read, and repeats', () => {
		const p = parseRows([
			['Good', '1/2/22'],
			['Good', '1/2/22'],
			['', '1/2/22'],
			['No such day', '2/30/22'],
			['Nonsense', 'yesterday'],
			['Not yet', '1/1/99']
		]);
		expect(p.rows).toEqual([{ title: 'Good', date: '2022-01-02' }]);
		expect(p.skipped).toBe(4);
	});

	it('refuses other files, and says which Netflix export to use', () => {
		expect(() => parseText('Name,Year\nDune,2021')).toThrow(ImportError);
		expect(() => parseText('Name,Year\nDune,2021')).toThrow(/Title and Date/);
		const request = 'Profile Name,Start Time,Duration,Attributes,Title\nme,2021-01-01 10:00:00,0:10:00,,Dune';
		expect(() => parseText(request)).toThrow(/download your personal information.*Download all/);
		expect(() => parseText('Title,Date\n')).toThrow(/empty/);
	});

	it('is one of the import sources', () => {
		expect(getSource('netflix')?.label).toBe('Netflix');
	});
});

// --- Looking up -----------------------------------------------------------------------------------

describe('resolveNetflix', () => {
	it('tells movies and episodes apart in every sample title', async () => {
		const plan = await resolveNetflix(parseRows(SAMPLE));
		expect(plan).toMatchObject({ source: 'netflix', review: true, nearDays: 1 });
		expect(movieIds(plan)).toEqual(['1', '2']);
		expect(episodes(plan, 104)).toEqual(['1x2']);
		expect(episodes(plan, 101)).toEqual(['1x1']);
		expect(episodes(plan, 103)).toEqual(['1x1']);
		expect(episodes(plan, 100)).toEqual(['3x1']);
		expect(episodes(plan, 102)).toEqual(['1x2']);
		expect(plan.unmatchedEpisodes).toEqual([]);
		expect(new Set(plan.items.map((i) => i.key)).size).toBe(plan.items.length);
		expect(plan.items.find((i) => i.ref?.providerId === '1')!.logs.map((l) => l.date)).toEqual([
			'2021-11-07'
		]);
	});

	it('finds episodes with no season label, as one show with the labelled ones, without movie look-ups', async () => {
		const plan = await planFor([
			'Gilmore Girls: Pilot',
			"Gilmore Girls: The Lorelais' First Day",
			'Gilmore Girls: Season 2: Sadie, Sadie',
			'Dexter: Crocodile',
			"Dexter: Season 2: It's Alive!",
			'Dexter: Dexter (Pilot)',
			'Crazy Ex-Girlfriend: Josh Just Happens to Live Here!',
			"Guillermo del Toro's Cabinet of Curiosities: Lot 36",
			'How to Get Away With Murder: Pilot'
		]);
		expect(plan.items).toHaveLength(5);
		expect(episodes(plan, 105)).toEqual(['1x1', '1x2', '2x1']);
		expect(episodes(plan, 107)).toEqual(['1x1', '1x2', '2x1']);
		expect(episodes(plan, 108)).toEqual(['1x1']);
		expect(episodes(plan, 109)).toEqual(['1x1']);
		expect(episodes(plan, 110)).toEqual(['1x1']);
		expect(calls.filter((c) => /search\/movie\?(Gilmore|Dexter)/.test(c))).toEqual([]);
	});

	it('keeps movies with a colon as movies', async () => {
		const plan = await planFor(
			[
				'Unknown Number: The High School Catfish',
				'John Mulaney: Baby J',
				'John Mulaney: Kid Gorgeous at Radio City',
				'Michael McIntyre: Showman'
			].map((t) => [t, '5/20/26'])
		);
		expect(movieIds(plan)).toEqual(['5', '6', '7', '8']);
		expect(plan.items).toHaveLength(4);
		expect(plan.unmatchedEpisodes).toEqual([]);
	});

	it('reads "Chapter One" as part of the episode name, not a season', async () => {
		const plan = await planFor([
			'Stranger Things: Chapter One: The Vanishing of Will Byers',
			'Stranger Things: Stranger Things 2: Chapter Five: Dig Dug'
		]);
		expect(episodes(plan, 100)).toEqual(['1x1', '2x2']);
		expect(plan.items).toHaveLength(1);
	});

	it('handles show names with colons', async () => {
		const plan = await planFor([
			'Physical: 100: Season 1: The Pecking Order',
			'Conversations with a Killer: The John Wayne Gacy Tapes: Sane Enough',
			'Blown Away: Christmas: Festive Food',
			'Blown Away: Season 3: Hot Shop'
		]);
		expect(episodes(plan, 111)).toEqual(['1x1']);
		expect(episodes(plan, 112)).toEqual(['1x1']);
		expect(episodes(plan, 113)).toEqual(['3x1']);
		expect(episodes(plan, 114)).toEqual(['1x1']);
	});

	it('reads S2 as a season and skips extra middle parts, but not for trailers', async () => {
		const plan = await planFor([
			'Love Is Blind: S2: Chicago: The Pods Are Open!',
			'Love Is Blind: S3: Dallas: After the Altar: Soulmates and Blank Slates',
			'Love Is Blind: S6: Charlotte Trailer: Love Is Blind'
		]);
		expect(episodes(plan, 115)).toEqual(['2x1', '3x1']);
		expect(unmatched(plan)).toEqual(['Love Is Blind: S6: Charlotte Trailer: Love Is Blind']);
	});

	it('takes a show TMDB calls something else only on strong episode evidence', async () => {
		const titles = [
			'Pokémon The Series: Indigo League: Pokémon - I Choose You!',
			'Pokémon The Series: Indigo League: Pokémon Emergency!',
			'Pokémon The Series: Indigo League: Ash Catches a Pokémon'
		];
		const plan = await planFor(titles);
		expect(episodes(plan, 116)).toEqual(['1x1', '1x2', '1x3']);
		expect(plan.items).toHaveLength(1);
		// Two episodes aren't enough
		const weak = await planFor(titles.slice(0, 2).map((t) => t.replace('Pokémon The', 'Monsters The')));
		expect(show(weak, 116)).toBeUndefined();
		expect(weak.items.every((i) => i.ref === null)).toBe(true);
	});

	it('maps generic names to their number only when the season is certain', async () => {
		const plan = await planFor([
			'Unbelievable: Limited Series: Episode 3',
			'All That: Season 3: Episode 2',
			'Wild Wild Country: Limited Series: Part 1',
			'All That: Volume 3: Episode 1'
		]);
		expect(episodes(plan, 103)).toEqual(['1x3']);
		expect(episodes(plan, 117)).toEqual(['3x2']);
		expect(episodes(plan, 118)).toEqual(['1x1']);
		expect(unmatched(plan)).toEqual(['All That: Volume 3: Episode 1']);
	});

	it('compares apostrophes, "&", accents, slashes, dots and stars as equal', async () => {
		const names = ['Zoes Extraordinary Dad', 'Salt and Pepper', 'Glee/Glum', 'The Big One'];
		// Netflix's spelling of the show: straight apostrophe or curly, "and", no accent
		const plan = await planFor(names.map((e) => `Zoe’s Playlist and Friends: Season 1: ${e}`));
		expect(episodes(plan, 119)).toEqual(['1x1', '1x2', '1x3', '1x4']);
		expect(plan.unmatchedEpisodes).toEqual([]);
	});

	it('never guesses a different wording or a name two episodes share', async () => {
		const plan = await planFor([
			'Unbreakable Kimmy Schmidt: Season 1: Kimmy is Rich*!',
			'Unbreakable Kimmy Schmidt: Season 1: Kimmy Goes Outside!',
			'Twice: Volume 5: Reunion',
			'Twice: Season 2: Later On'
		]);
		expect(episodes(plan, 120)).toEqual(['1x2']);
		expect(episodes(plan, 121)).toEqual(['2x2']);
		expect(unmatched(plan)).toEqual([
			'Twice: Volume 5: Reunion',
			'Unbreakable Kimmy Schmidt: Season 1: Kimmy is Rich*!'
		]);
	});

	it('reads "vs." as "versus", and skips a show name repeated in the episode name', async () => {
		const plan = await planFor(['The Bus Show: The Bus Show for Lunch', 'The Bus Show: Cats Vs. Dogs']);
		expect(episodes(plan, 123)).toEqual(['1x1', '1x2']);
		expect(plan.items).toHaveLength(1);
		expect(plan.unmatchedEpisodes).toEqual([]);
	});

	it('lists an unknown episode of a known show as an episode, not as a movie to add', async () => {
		// On its own, and among others that match nothing either
		for (const titles of [
			['The Bus Show: Other Name'],
			['The Bus Show: Other Name', 'The Bus Show: Another Name']
		]) {
			const plan = await planFor(titles);
			expect(plan.items).toEqual([]);
			expect(unmatched(plan)).toEqual([...titles].sort());
		}
	});

	it('makes no item for a show with nothing matched, and a plain one for an unknown show', async () => {
		const plan = await planFor([
			['The Crown: Season 1: Not An Episode', '5/21/22'],
			['The Crown: Season 1: Not An Episode', '5/20/22'],
			['No Such Show: Season 1: Hello', '5/19/22']
		]);
		expect(plan.items).toHaveLength(1);
		expect(plan.items[0]).toMatchObject({
			kind: 'tv',
			ref: null,
			sourceTitle: 'No Such Show',
			episodes: [],
			logs: [],
			dates: ['2022-05-19']
		});
		expect(plan.unmatchedEpisodes).toHaveLength(2);
	});

	it('skips same-named movies that came out after the watch year', async () => {
		const plan = await planFor([
			['Twin Movie', '5/20/22'],
			['Tomorrow Film', '5/19/22']
		]);
		expect(plan.items.find((i) => i.sourceTitle === 'Twin Movie')!.ref?.providerId).toBe('4');
		expect(plan.items.find((i) => i.sourceTitle === 'Tomorrow Film')!.ref).toBeNull();
	});

	it('needs TMDB', async () => {
		env.TMDB_API_KEY = '';
		await expect(resolveNetflix(parseRows(SAMPLE))).rejects.toThrow(/TMDB/);
	});
});

// --- Previewing and writing -----------------------------------------------------------------------

const HISTORY: [string, string][] = [
	['Love Hard', '11/8/21'],
	['Love Hard', '11/7/21'],
	['Gilmore Girls: Season 2: Sadie, Sadie', '6/1/21'],
	['Gilmore Girls: Pilot', '1/5/20'],
	['Twin Movie', '1/2/20'],
	['The Crown: Season 1: Not An Episode', '1/1/20']
];

describe('selectFromPlan', () => {
	it('drops unticked titles and everything before the day, without changing the plan', async () => {
		const plan = await resolveNetflix(parseRows(HISTORY));
		const copy = structuredClone(plan);
		const out = selectFromPlan(plan, { since: '2021-06-01', exclude: ['movie:1'] });
		expect(out.items.map((i) => i.key)).toEqual(['tv:105']);
		expect(out.items[0].episodes.map((e) => e.date)).toEqual(['2021-06-01']);
		expect(out.unmatchedEpisodes).toEqual([]);
		expect(plan).toEqual(copy);
		expect(selectFromPlan(plan, { since: null, exclude: [] }).items).toEqual(plan.items);
	});

	it('takes only real days', () => {
		expect(realDay('2024-02-29')).toBe('2024-02-29');
		expect(realDay('2023-02-29')).toBeNull();
		expect(realDay('soon')).toBeNull();
		expect(realDay(null)).toBeNull();
	});
});

describe('importing a Netflix plan', () => {
	it('previews title by title, with totals that are the sums, and re-imports nothing', async () => {
		const userId = newUser();
		const plan = await resolveNetflix(parseRows(HISTORY));
		const pv = previewPlan(userId, plan);
		expect(pv.titles!.map((t) => t.key)).toEqual(['movie:1', 'tv:105', 'movie:4']);
		expect(pv.titles![0]).toMatchObject({
			firstDate: '2021-11-07',
			lastDate: '2021-11-08',
			outcome: 'new',
			logsAdded: 2
		});
		expect(pv.unmatchedEpisodes).toHaveLength(1);
		for (const k of pv.kinds) {
			const mine = pv.titles!.filter((t) => t.kind === k.kind);
			expect(k.items).toBe(mine.length);
			for (const f of ['logsAdded', 'logsSkipped', 'episodesAdded', 'episodesSkipped'] as const)
				expect(k[f]).toBe(mine.reduce((sum, t) => sum + t[f], 0));
		}
		const nothing = previewPlan(
			userId,
			selectFromPlan(plan, { since: '2025-01-01', exclude: [] }),
			kindsOf(plan)
		);
		expect(nothing.titles).toEqual([]);
		expect(nothing.kinds.map((k) => k.items)).toEqual([0, 0]);
		expect(nothing.lists.map((l) => l.kind).sort()).toEqual(['movie', 'tv']);

		await run(userId, plan);
		// Two days running in the file are two viewings
		expect(logsOf(userId)).toHaveLength(3);
		expect(watchesOf(userId)).toHaveLength(2);
		const items = itemsOf(userId).length;
		const again = await run(userId, plan);
		for (const k of again.kinds) expect(k).toMatchObject({ newItems: 0, logsAdded: 0, episodesAdded: 0 });
		expect(itemsOf(userId)).toHaveLength(items);
		expect(logsOf(userId)).toHaveLength(3);
		expect(watchesOf(userId)).toHaveLength(2);
		expect(previewPlan(userId, plan).titles!.every((t) => t.outcome === 'unchanged')).toBe(true);
	});

	it('does not log a viewing the person already logged a day away, and leaves their entries alone', async () => {
		const userId = newUser();
		const list = createCategoryFromTemplate(userId, 'movies');
		const status = list.statuses.at(-1)!.key;
		const item = db()
			.insert(schema.items)
			.values({
				userId,
				categoryId: list.id,
				title: 'Love Hard',
				status,
				provider: 'tmdb',
				providerKind: 'movie',
				providerId: '1'
			})
			.returning()
			.get();
		db()
			.insert(schema.itemLogs)
			.values({ itemId: item.id, userId, date: '2021-11-09', rating: 70, notes: 'Mine' })
			.run();
		const plan = await planFor([
			['Love Hard', '11/8/21'],
			['Love Hard', '11/7/21']
		]);
		const result = await run(userId, plan);
		// The 8th is a day from the person's log; the 7th is two days from it
		expect(result.kinds[0]).toMatchObject({ logsAdded: 1, logsSkipped: 1 });
		const logs = db()
			.select()
			.from(schema.itemLogs)
			.where(and(eq(schema.itemLogs.itemId, item.id), eq(schema.itemLogs.userId, userId)))
			.all();
		expect(logs.map((l) => l.date).sort()).toEqual(['2021-11-07', '2021-11-09']);
		expect(logs.find((l) => l.date === '2021-11-09')).toMatchObject({ rating: 70, notes: 'Mine' });
		expect(db().select().from(schema.items).where(eq(schema.items.id, item.id)).get()!.status).toBe(status);
	});

	it('never writes an unticked title, even when a stopped import is run again', async () => {
		const userId = newUser();
		const bytes = strToU8(csv(HISTORY));
		const token = await startUpload(userId, 'netflix', [{ name: 'n.csv', bytes }]);
		const until = async (state: string) => {
			await vi.waitFor(async () => expect((await jobStatus(userId, token)).state).toBe(state), 5000);
			return jobStatus(userId, token);
		};
		await until('ready');
		const since = await jobStatus(userId, token, '2021-01-01');
		expect(since.state === 'ready' && since.preview.titles!.map((t) => t.key)).toEqual(['movie:1', 'tv:105']);

		rawDb().exec(
			`CREATE TRIGGER stop_import BEFORE INSERT ON items WHEN NEW.user_id = ${userId}
			 BEGIN SELECT RAISE(ABORT, 'stop'); END`
		);
		const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await startApply(userId, token, {}, false, { since: null, exclude: ['movie:1'] });
		await until('error');
		rawDb().exec('DROP TRIGGER stop_import');
		quiet.mockRestore();
		// A reloaded page would send nothing left out
		await startApply(userId, token, {}, false);
		await until('done');
		expect(
			itemsOf(userId)
				.map((i) => i.providerId)
				.sort()
		).toEqual(['105', '4']);
	});

	it('makes no list for a kind with nothing left to import', async () => {
		const userId = newUser();
		const plan = await planFor(['Love Hard', 'No Such Show: Season 1: Hello']);
		const result = await run(userId, plan);
		expect(result.createdLists).toEqual(['Movies']);
	});
});
