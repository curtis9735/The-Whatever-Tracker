import { strToU8, zipSync } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-lb-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { env } = await import('$env/dynamic/private');
const { db, schema } = await import('../db');
const { createCategoryFromTemplate } = await import('../services/categories');
const { parseLetterboxd, resolveLetterboxd } = await import('./letterboxd');
const { pickMatch } = await import('./matching');
const { applyPlan, kindsOf, previewPlan, resolveOptions } = await import('./plan');
const { readUploads } = await import('./zip');
const { ImportError } = await import('./yamtrack');

const files = {
	'diary.csv': [
		'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date',
		'2021-10-23,Dune,2021,https://boxd.it/aaa,4.5,,"imax, favourite",2021-10-22',
		'2024-03-02,Dune,2021,https://boxd.it/bbb,5,Yes,,2024-03-01',
		'2020-05-06,Oldboy,2003,https://boxd.it/ccc,3,,,2020-05-05'
	].join('\n'),
	'ratings.csv': [
		'Date,Name,Year,Letterboxd URI,Rating',
		'2021-10-23,Dune,2021,https://boxd.it/film1,4.5',
		'2020-05-06,Oldboy,2003,https://boxd.it/film2,3'
	].join('\n'),
	'watched.csv': [
		'Date,Name,Year,Letterboxd URI',
		'2021-10-23,Dune,2021,https://boxd.it/film1',
		'2020-05-06,Oldboy,2003,https://boxd.it/film2',
		'2019-01-01,Seen Only,2000,https://boxd.it/film3',
		'2019-01-02,Nonexistent Film,1999,https://boxd.it/film4'
	].join('\n'),
	'watchlist.csv': [
		'Date,Name,Year,Letterboxd URI',
		'2022-01-01,Want To See,2022,https://boxd.it/film5',
		'2022-01-02,Dune,2021,https://boxd.it/film1'
	].join('\n'),
	'reviews.csv': [
		'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date',
		'2024-03-02,Dune,2021,https://boxd.it/bbb,5,Yes,"Even better, the second time.",,2024-03-01',
		'2020-05-06,Oldboy,2003,https://boxd.it/ccc,3,,Great.,,'
	].join('\n'),
	// Folders the importer must not read
	'deleted/diary.csv':
		'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n2000-01-01,Deleted,2000,x,,,,2000-01-01',
	'lists/mine.csv': 'Letterboxd list export v7\nName,Year\nignored,2000',
	'profile.csv': 'Date Joined,Username\n2020-01-01,me'
};

const zipped = () => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

describe('parseLetterboxd', () => {
	const parsed = parseLetterboxd(readUploads([{ name: 'letterboxd-me.zip', bytes: zipped() }]));
	const byName = Object.fromEntries(parsed.films.map((f) => [f.name, f]));

	it('reads the diary, with rewatches, tags and the day it was watched', () => {
		expect(Object.keys(byName).sort()).toEqual([
			'Dune',
			'Nonexistent Film',
			'Oldboy',
			'Seen Only',
			'Want To See'
		]);
		const dune = byName.Dune;
		expect(dune.entries.map((e) => [e.date, e.rating, e.rewatch])).toEqual([
			['2021-10-22', 90, false],
			['2024-03-01', 100, true]
		]);
		expect(dune.tags).toEqual(['imax', 'favourite']);
	});

	it('joins reviews to the diary entry of the day, or the film when there is no day', () => {
		expect(byName.Dune.entries[1].review).toBe('Even better, the second time.');
		expect(byName.Dune.entries[0].review).toBeNull();
		expect(byName.Oldboy.review).toBe('Great.');
	});

	it('reads ratings, the watched list and the watchlist, and ignores deleted/ and lists/', () => {
		expect(byName.Dune.rating).toBe(90);
		expect(byName['Seen Only'].watched).toBe(true);
		expect(byName['Want To See'].watchlist).toBe(true);
		expect(byName['Want To See'].watched).toBe(false);
		expect(byName.Deleted).toBeUndefined();
	});

	it('takes loose CSV files, telling them apart by their columns or names', () => {
		const p = parseLetterboxd([{ name: 'my-reviews.csv', text: files['reviews.csv'] }]);
		expect(p.films.map((f) => f.name).sort()).toEqual(['Dune', 'Oldboy']);
		const w = parseLetterboxd([{ name: 'watchlist.csv', text: files['watchlist.csv'] }]);
		expect(w.films.every((f) => f.watchlist)).toBe(true);
	});

	it('refuses files that are not a Letterboxd export', () => {
		expect(() => parseLetterboxd([{ name: 'x.csv', text: 'a,b\n1,2' }])).toThrow(ImportError);
		expect(() => parseLetterboxd([{ name: 'profile.csv', text: 'Date Joined,Username\n1,2' }])).toThrow(
			ImportError
		);
	});
});

describe('pickMatch', () => {
	const c = (id: number, title: string, year: number | null, originalTitle = title) => ({
		id,
		title,
		originalTitle,
		year,
		posterPath: null
	});
	it('prefers the exact year, accepts one year off, and never takes another name', () => {
		const cands = [c(1, 'Dune', 1984), c(2, 'Dune', 2021)];
		expect(pickMatch(cands, 'Dune', 2021)?.id).toBe(2);
		expect(pickMatch(cands, 'Dune', 1985)?.id).toBe(1);
		expect(pickMatch(cands, 'Dune', 2000)).toBeNull();
		expect(pickMatch(cands, 'Dune Part Two', 2021)).toBeNull();
	});
	it('ignores case, accents and punctuation, and knows original titles', () => {
		expect(pickMatch([c(1, 'Amélie', 2001, 'Le Fabuleux Destin d’Amélie Poulain')], 'amelie', 2001)?.id).toBe(
			1
		);
		expect(
			pickMatch(
				[c(1, 'Amélie', 2001, 'Le Fabuleux Destin d’Amélie Poulain')],
				'Le fabuleux destin d Amelie Poulain',
				2001
			)?.id
		).toBe(1);
	});
});

// --- Looking up on TMDB (mocked) and writing -----------------------------------------------------

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
let searches: string[] = [];

beforeEach(() => {
	searches = [];
	env.TMDB_API_KEY = 'test-key';
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			const path = url.pathname.replace('/3', '');
			if (path !== '/search/movie') return new Response('{}', { status: 404 });
			const q = url.searchParams.get('query');
			const year = url.searchParams.get('year');
			searches.push(`${q}|${year ?? ''}`);
			const hit = (id: number, title: string, date: string) => ({
				id,
				title,
				original_title: title,
				release_date: date,
				poster_path: `/p${id}.jpg`
			});
			if (q === 'Dune' && year === '2021') return json({ results: [hit(438631, 'Dune', '2021-09-15')] });
			// TMDB dates Oldboy a year later than Letterboxd does
			if (q === 'Oldboy' && !year) return json({ results: [hit(670, 'Oldboy', '2004-04-02')] });
			if (q === 'Seen Only') return json({ results: [hit(9001, 'Seen Only', '2000-06-01')] });
			if (q === 'Want To See') return json({ results: [hit(9002, 'Want To See', '2022-02-02')] });
			return json({ results: [] });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
function newUser() {
	const user = db()
		.insert(schema.users)
		.values({ username: `lb${++n}`, displayName: 'u', passwordHash: 'x' })
		.returning()
		.get();
	return user.id;
}

const parsedExport = () => parseLetterboxd(readUploads([{ name: 'e.zip', bytes: zipped() }]));

describe('resolveLetterboxd', () => {
	it('matches by title and year, then a year off, and leaves the rest as not found', async () => {
		const plan = await resolveLetterboxd(parsedExport());
		const byTitle = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		expect(byTitle.Dune.ref).toEqual({ provider: 'tmdb', providerKind: 'movie', providerId: '438631' });
		expect(byTitle.Dune.imageUrl).toMatch(/\/p438631\.jpg$/);
		expect(byTitle.Oldboy.ref?.providerId).toBe('670');
		expect(byTitle['Nonexistent Film'].ref).toBeNull();
		// Oldboy was asked for with its year first, then without it
		expect(searches).toContain('Oldboy|2003');
		expect(searches).toContain('Oldboy|');
	});

	it('says so when TMDB is not set up', async () => {
		env.TMDB_API_KEY = '';
		await expect(resolveLetterboxd(parsedExport())).rejects.toThrow(/TMDB/);
	});

	it('builds logs, ratings, shelves and notes', async () => {
		const plan = await resolveLetterboxd(parsedExport());
		const byTitle = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		expect(byTitle.Dune.logs).toEqual([
			{ date: '2021-10-22', rating: 90, notes: null },
			{ date: '2024-03-01', rating: 100, notes: 'Rewatch\n\nEven better, the second time.' }
		]);
		expect(byTitle.Dune.planned).toBe(false); // on the watchlist but watched
		expect(byTitle['Want To See'].planned).toBe(true);
		expect(byTitle.Oldboy.notes).toBe('Great.');
		expect(byTitle['Seen Only'].logs).toEqual([]);
		expect(byTitle['Seen Only'].done).toBe(true);
	});
});

describe('importing a Letterboxd plan', () => {
	function itemsOf(userId: number) {
		return db().select().from(schema.items).where(eq(schema.items.userId, userId)).all();
	}
	function logsOf(userId: number, itemId: number) {
		return db()
			.select()
			.from(schema.itemLogs)
			.where(and(eq(schema.itemLogs.userId, userId), eq(schema.itemLogs.itemId, itemId)))
			.orderBy(schema.itemLogs.date)
			.all();
	}

	it('creates items, logs, ratings and statuses, and a second import adds nothing', async () => {
		const userId = newUser();
		const movies = createCategoryFromTemplate(userId, 'movies');
		const plan = await resolveLetterboxd(parsedExport());

		const preview = previewPlan(userId, plan);
		const totals = preview.kinds[0];
		expect(totals).toMatchObject({
			items: 4,
			unmatched: 1,
			newItems: 4,
			logsAdded: 3,
			ratings: 2,
			planned: 1
		});
		expect(preview.notFound.map((f) => f.title)).toEqual(['Nonexistent Film']);
		expect(preview.lists[0].options[0].id).toBe(movies.id);

		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		const first = await applyPlan(userId, plan, options);
		expect(first.kinds[0]).toMatchObject({ newItems: 4, logsAdded: 3, ratings: 2, planned: 1 });
		expect(first.skippedUnmatched).toBe(1);

		const items = itemsOf(userId);
		expect(items).toHaveLength(4);
		const dune = items.find((i) => i.providerId === '438631')!;
		expect(dune.categoryId).toBe(movies.id);
		expect(dune.status).toBe('completed');
		// The average of its two rated logs (90 and 100)
		expect(dune.rating).toBe(95);
		expect(dune.lastLoggedAt).toBe('2024-03-01');
		expect(dune.externalUrl).toBe('https://www.themoviedb.org/movie/438631');
		const logs = logsOf(userId, dune.id);
		expect(logs.map((l) => [l.date, l.rating])).toEqual([
			['2021-10-22', 90],
			['2024-03-01', 100]
		]);
		expect(logs[1].notes).toContain('Rewatch');
		expect(items.find((i) => i.providerId === '9002')!.status).toBe('planning');
		const seen = items.find((i) => i.providerId === '9001')!;
		expect(seen.status).toBe('completed');
		expect(logsOf(userId, seen.id)).toEqual([]);
		// A review with no watched date goes on a log; item notes are no longer written
		const oldboy = items.find((i) => i.providerId === '670')!;
		expect(oldboy.notes).toBeNull();
		expect(logsOf(userId, oldboy.id).map((l) => l.notes)).toContain('Great.');
		const tags = db()
			.select({ name: schema.tags.name })
			.from(schema.itemTags)
			.innerJoin(schema.tags, eq(schema.itemTags.tagId, schema.tags.id))
			.where(eq(schema.itemTags.itemId, dune.id))
			.all();
		expect(tags.map((t) => t.name).sort()).toEqual(['favourite', 'imax']);

		// Again: nothing is added, and the preview says everything is already there
		const again = await applyPlan(userId, plan, options);
		expect(again.kinds[0]).toMatchObject({
			newItems: 0,
			logsAdded: 0,
			ratings: 0,
			planned: 0,
			logsSkipped: 3
		});
		expect(itemsOf(userId)).toHaveLength(4);
		expect(logsOf(userId, dune.id)).toHaveLength(2);
		expect(again.kinds[0]).toMatchObject({ items: 4, existingItems: 4, updatedItems: 0 });
		expect(previewPlan(userId, plan).kinds[0]).toMatchObject({
			newItems: 0,
			existingItems: 4,
			updatedItems: 0,
			logsAdded: 0
		});
	});

	it('counts a title once, however often the file lists it', async () => {
		const userId = newUser();
		createCategoryFromTemplate(userId, 'movies');
		const plan = await resolveLetterboxd(parsedExport());
		const matched = plan.items.filter((i) => i.ref);
		const twice = {
			...plan,
			items: [...plan.items, ...matched.map((i) => ({ ...i, key: `${i.key}:again` }))]
		};
		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		const fresh = { items: 4, newItems: 4, existingItems: 0, updatedItems: 0 };
		expect(previewPlan(userId, twice).kinds[0]).toMatchObject(fresh);
		expect((await applyPlan(userId, twice, options)).kinds[0]).toMatchObject(fresh);

		// One entry that brings something new makes its title "updated", not one more title
		const dune = matched.find((i) => i.sourceTitle === 'Dune')!;
		const more = {
			...plan,
			items: [
				...plan.items,
				{ ...dune, key: 'more', logs: [{ date: '2025-01-05', rating: null, notes: null }] }
			]
		};
		const changed = { items: 4, newItems: 0, existingItems: 4, updatedItems: 1 };
		expect(previewPlan(userId, more).kinds[0]).toMatchObject(changed);
		expect((await applyPlan(userId, more, options)).kinds[0]).toMatchObject(changed);
	});

	it('keeps a status you already have, and watched beats planned', async () => {
		const userId = newUser();
		const movies = createCategoryFromTemplate(userId, 'movies');
		db()
			.insert(schema.items)
			.values([
				{
					userId,
					categoryId: movies.id,
					title: 'Dune',
					status: 'dropped',
					rating: 20,
					custom: {},
					provider: 'tmdb',
					providerKind: 'movie',
					providerId: '438631'
				},
				{
					userId,
					categoryId: movies.id,
					title: 'Seen Only',
					status: 'planning',
					rating: null,
					custom: {},
					provider: 'tmdb',
					providerKind: 'movie',
					providerId: '9001'
				}
			])
			.run();
		const plan = await resolveLetterboxd(parsedExport());
		await applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, false));
		const items = itemsOf(userId);
		const dune = items.find((i) => i.providerId === '438631')!;
		expect(dune.status).toBe('dropped');
		// The rating is now the average of the logs the import added (90 and 100), not the old cached 20
		expect(dune.rating).toBe(95);
		expect(logsOf(userId, dune.id)).toHaveLength(2);
		expect(items.find((i) => i.providerId === '9001')!.status).toBe('completed');
	});

	it('fills the empty rating of a log already on that day instead of adding another', async () => {
		const userId = newUser();
		const movies = createCategoryFromTemplate(userId, 'movies');
		const dune = db()
			.insert(schema.items)
			.values({
				userId,
				categoryId: movies.id,
				title: 'Dune',
				status: 'completed',
				custom: {},
				provider: 'tmdb',
				providerKind: 'movie',
				providerId: '438631'
			})
			.returning()
			.get();
		// A log from the same day as the export's first watch, with nothing on it
		db().insert(schema.itemLogs).values({ itemId: dune.id, userId, date: '2021-10-22' }).run();
		const plan = await resolveLetterboxd(parsedExport());
		await applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, false));
		const logs = logsOf(userId, dune.id);
		// The existing day got the export's rating; only the second watch is new
		expect(logs.map((l) => [l.date, l.rating])).toEqual([
			['2021-10-22', 90],
			['2024-03-01', 100]
		]);
		expect(logs[0].external).toBeNull();
		const after = db().select().from(schema.items).where(eq(schema.items.id, dune.id)).get()!;
		expect(after.rating).toBe(95);
	});

	it('can add the films that were not found as plain items, once', async () => {
		const userId = newUser();
		const plan = await resolveLetterboxd(parsedExport());
		const options = resolveOptions(userId, kindsOf(plan), {}, true);
		expect(options.lists.movie).toBe('new');
		const first = await applyPlan(userId, plan, options);
		expect(first.createdLists).toEqual(['Movies']);
		const manual = itemsOf(userId).filter((i) => !i.provider);
		expect(manual.map((i) => i.title)).toEqual(['Nonexistent Film']);
		expect(manual[0].status).toBe('completed');
		const second = await applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, true));
		expect(second.createdLists).toEqual([]);
		expect(itemsOf(userId).filter((i) => !i.provider)).toHaveLength(1);
	});

	it('judges an item on another list by that list’s own statuses', async () => {
		const userId = newUser();
		const movies = createCategoryFromTemplate(userId, 'movies');
		const second = createCategoryFromTemplate(userId, 'movies');
		db()
			.update(schema.categories)
			.set({
				statuses: [
					{ key: 'to-watch', label: 'To watch', group: 'planned' },
					{ key: 'seen', label: 'Seen', group: 'done' }
				]
			})
			.where(eq(schema.categories.id, second.id))
			.run();
		const put = (categoryId: number, providerId: string, status: string | null) =>
			db()
				.insert(schema.items)
				.values({
					userId,
					categoryId,
					title: providerId,
					status,
					custom: {},
					provider: 'tmdb',
					providerKind: 'movie',
					providerId
				})
				.run();
		// The first list holds more, so it is the one the import goes into
		for (const id of ['1', '2', '3']) put(movies.id, id, 'completed');
		put(second.id, '438631', 'to-watch');
		put(second.id, '9001', null);
		const plan = await resolveLetterboxd(parsedExport());
		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		expect(options.lists.movie).toBe(movies.id);
		await applyPlan(userId, plan, options);
		const by = Object.fromEntries(itemsOf(userId).map((i) => [i.providerId, i.status]));
		expect(by['438631']).toBe('seen');
		expect(by['9001']).toBe('seen');
	});

	it('only ever uses the importer own lists', async () => {
		const owner = newUser();
		const other = newUser();
		createCategoryFromTemplate(owner, 'movies');
		const plan = await resolveLetterboxd(parsedExport());
		const options = resolveOptions(other, kindsOf(plan), {}, false);
		expect(options.lists.movie).toBe('new');
		await applyPlan(other, plan, options);
		expect(itemsOf(owner)).toHaveLength(0);
		expect(itemsOf(other).length).toBeGreaterThan(0);
	});
});
