import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-quick-'));
	return {
		env: {
			DATA_DIR: dir,
			MIGRATIONS_DIR: path.resolve('drizzle'),
			TMDB_API_KEY: 'test-key',
			SETLISTFM_API_KEY: 'test-key'
		}
	};
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { saveShares } = await import('./services/access');
const { addLog, createItem, getItem } = await import('./services/items');
const { quickCheckin, quickItem, quickLog, checkinSchema, logSchema } = await import('./services/quick');
const { currentWatching } = await import('./services/watching');

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** TMDB (one ended show of two seasons, any movie), Open Library and setlist.fm */
beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			if (url.hostname.includes('setlist')) {
				return json({
					total: 1,
					setlist: [
						{
							id: 'abc',
							eventDate: '10-10-2026',
							artist: { name: 'Someone' },
							venue: { name: 'The Hall', city: { name: 'Town', country: { code: 'US' } } },
							sets: { set: [] }
						}
					]
				});
			}
			if (url.hostname.includes('openlibrary')) {
				const work = url.pathname.match(/^\/works\/(OL\d+W)\.json$/);
				return json(work ? { key: `/works/${work[1]}`, title: 'A Book' } : { docs: [] });
			}
			const path = url.pathname.replace('/3', '');
			const movie = path.match(/^\/movie\/(\d+)$/);
			if (movie) return json({ id: Number(movie[1]), title: `Movie ${movie[1]}`, runtime: 100 });
			const tv = path.match(/^\/tv\/(\d+)(?:\/season\/(\d+))?$/);
			if (tv && tv[2] === undefined) {
				return json({
					id: Number(tv[1]),
					name: `Show ${tv[1]}`,
					status: 'Ended',
					first_air_date: '2010-01-01',
					last_episode_to_air: { season_number: 2, episode_number: 2, air_date: '2011-01-08' },
					seasons: [
						{ season_number: 1, episode_count: 2, air_date: '2010-01-01' },
						{ season_number: 2, episode_count: 2, air_date: '2011-01-01' }
					]
				});
			}
			if (tv && (tv[2] === '1' || tv[2] === '2')) {
				return json({
					season_number: Number(tv[2]),
					episodes: [1, 2].map((n) => ({
						episode_number: n,
						name: `Part ${n}`,
						air_date: `201${Number(tv[2]) - 1}-01-0${n}`,
						runtime: 30
					}))
				});
			}
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
let tmdb = 100;
let entry = 0;
const newTmdb = () => String((tmdb += 1));
const entryId = () => `entry-${String((entry += 1)).padStart(6, '0')}`;

function person() {
	return db()
		.insert(schema.users)
		.values({ username: `q${++n}`, displayName: 'Sam', passwordHash: 'x' })
		.returning()
		.get();
}

function account() {
	const user = person();
	const movies = createCategoryFromTemplate(user.id, 'movies');
	const tv = createCategoryFromTemplate(user.id, 'tv-shows');
	const books = createCategoryFromTemplate(user.id, 'books');
	return { user, movies, tv, books };
}

const newMovie = (categoryId: number) => ({
	provider: 'tmdb',
	kind: 'movie',
	id: newTmdb(),
	categoryId
});
const newShow = (categoryId: number) => ({ provider: 'tmdb', kind: 'tv', id: newTmdb(), categoryId });
const logInput = (rest: object) =>
	logSchema.parse({ entryId: entryId(), date: '2026-10-10', rating: null, ...rest });

const count = (sql: string, ...p: unknown[]) =>
	(
		rawDb()
			.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
			.get(...p) as { n: number }
	).n;
const itemsOf = (userId: number) => count('items WHERE user_id = ?', userId);
const logsOf = (userId: number) =>
	rawDb().prepare('SELECT * FROM item_logs WHERE user_id = ? ORDER BY id').all(userId) as {
		item_id: number;
		date: string;
		rating: number | null;
		notes: string | null;
		location: string | null;
		external: string | null;
	}[];

async function refused(work: () => unknown, status: number) {
	await expect((async () => work())()).rejects.toMatchObject({ status });
}

describe('checking in from search', () => {
	it('adds a new movie and starts watching it', async () => {
		const a = account();
		const { id } = await quickCheckin(a.user.id, newMovie(a.movies.id));
		expect(currentWatching(a.user.id).live).toMatchObject({ itemId: id, kind: 'movie' });
		expect(getItem(a.user.id, id).status).toBe('watching');
		expect(logsOf(a.user.id)).toHaveLength(0);
	});

	it('adds a new show and checks in to the picked episode', async () => {
		const a = account();
		const { id } = await quickCheckin(a.user.id, { ...newShow(a.tv.id), season: 2, episode: 1 });
		expect(currentWatching(a.user.id).live).toMatchObject({ itemId: id, season: 2, episode: 1 });
	});

	it('uses an item that is already there, by id or by search result', async () => {
		const a = account();
		const ref = newMovie(a.movies.id);
		const item = createItem(a.user.id, {
			categoryId: a.movies.id,
			title: 'Mine',
			provider: 'tmdb',
			providerKind: 'movie',
			providerId: ref.id
		});
		expect(await quickCheckin(a.user.id, { itemId: item.id })).toEqual({ id: item.id });
		expect(await quickCheckin(a.user.id, ref)).toEqual({ id: item.id });
		expect(itemsOf(a.user.id)).toBe(1);
	});

	it('adds nothing while something else is running, until told what to do with it', async () => {
		const a = account();
		const first = await quickCheckin(a.user.id, newMovie(a.movies.id));
		const next = newMovie(a.movies.id);
		await expect(quickCheckin(a.user.id, next)).rejects.toMatchObject({ itemId: first.id });
		expect(itemsOf(a.user.id)).toBe(1);

		const second = await quickCheckin(a.user.id, { ...next, replace: 'cancel' });
		expect(currentWatching(a.user.id).live?.itemId).toBe(second.id);
		expect(logsOf(a.user.id)).toHaveLength(0);

		const third = await quickCheckin(a.user.id, { ...newMovie(a.movies.id), replace: 'finish' });
		expect(currentWatching(a.user.id).live?.itemId).toBe(third.id);
		expect(logsOf(a.user.id).map((l) => l.item_id)).toEqual([second.id]);
	});

	it('refuses an episode TMDB doesn’t list, or none, before adding the show', async () => {
		const a = account();
		const show = newShow(a.tv.id);
		await expect(quickCheckin(a.user.id, { ...show, season: 1, episode: 9 })).rejects.toThrow('S1 E9');
		await expect(quickCheckin(a.user.id, show)).rejects.toThrow('Pick a season');
		expect(itemsOf(a.user.id)).toBe(0);
	});

	it('refuses lists and items that aren’t theirs to use', async () => {
		const a = account();
		const other = account();
		await refused(() => quickCheckin(a.user.id, newMovie(other.movies.id)), 404);
		saveShares(other.user.id, other.movies.id, [{ userId: a.user.id, role: 'view' }]);
		await refused(() => quickCheckin(a.user.id, newMovie(other.movies.id)), 403);
		const hidden = createItem(other.user.id, { categoryId: other.books.id, title: 'Private' });
		await refused(() => quickCheckin(a.user.id, { itemId: hidden.id }), 404);
		expect(itemsOf(other.user.id)).toBe(1);
	});
});

describe('logging from search', () => {
	it('adds a new movie as done, with one log holding the rating and notes', async () => {
		const a = account();
		const saved = await quickLog(
			a.user.id,
			logInput({ ...newMovie(a.movies.id), rating: 8, notes: 'Loved it' })
		);
		expect(saved.next).toBe(`/items/${saved.id}`);
		expect(getItem(a.user.id, saved.id).status).toBe('completed');
		expect(logsOf(a.user.id)).toMatchObject([{ date: '2026-10-10', rating: 80, notes: 'Loved it' }]);
	});

	it('adds a new show and logs the picked episode', async () => {
		const a = account();
		const saved = await quickLog(a.user.id, logInput({ ...newShow(a.tv.id), season: 1, episode: 2 }));
		expect(count('episode_watches WHERE log_id = ?', saved.logId)).toBe(1);
		expect(getItem(a.user.id, saved.id).status).toBe('watching');
	});

	it('refuses an unlisted episode before adding the show', async () => {
		const a = account();
		const input = logInput({ ...newShow(a.tv.id), season: 1, episode: 9 });
		await expect(quickLog(a.user.id, input)).rejects.toThrow('S1 E9');
		expect(itemsOf(a.user.id)).toBe(0);
	});

	it('adds something that isn’t from TMDB, looking up the show on a setlist list', async () => {
		const a = account();
		rawDb()
			.prepare('UPDATE categories SET provider_kinds = ? WHERE id = ?')
			.run(JSON.stringify(['openlibrary:book', 'setlistfm:setlist']), a.books.id);
		const input = logInput({
			provider: 'openlibrary',
			kind: 'book',
			id: 'OL1W',
			categoryId: a.books.id
		});
		const saved = await quickLog(a.user.id, input);
		expect(saved.next).toBe(`/items/${saved.id}?saved=${saved.logId}`);
		const [log] = logsOf(a.user.id);
		expect(log.location).toContain('The Hall');
		expect(JSON.parse(log.external!)).toMatchObject({
			offlineId: input.entryId,
			setlist: { id: 'abc' }
		});
	});

	it('moves a planned item to done', async () => {
		const a = account();
		const item = createItem(a.user.id, {
			categoryId: a.books.id,
			title: 'Someday',
			status: a.books.statuses.find((s) => s.group === 'planned')!.key
		});
		await quickLog(a.user.id, logInput({ itemId: item.id }));
		const done = a.books.statuses.find((s) => s.group === 'done')!.key;
		expect(getItem(a.user.id, item.id).status).toBe(done);
		expect(logsOf(a.user.id)).toHaveLength(1);
	});

	it('saves one log when the same entry is sent again, or twice at once', async () => {
		const a = account();
		const input = logInput(newMovie(a.movies.id));
		const [one, two] = await Promise.all([quickLog(a.user.id, input), quickLog(a.user.id, input)]);
		const three = await quickLog(a.user.id, input);
		expect([two.logId, three.logId]).toEqual([one.logId, one.logId]);
		expect(logsOf(a.user.id)).toHaveLength(1);
		expect(itemsOf(a.user.id)).toBe(1);
	});

	it('logs on a list shared to view, but never adds to one', async () => {
		const owner = account();
		const friend = person();
		const item = createItem(owner.user.id, { categoryId: owner.books.id, title: 'Shared' });
		saveShares(owner.user.id, owner.books.id, [{ userId: friend.id, role: 'view' }]);
		await quickLog(friend.id, logInput({ itemId: item.id }));
		expect(logsOf(friend.id)).toHaveLength(1);
		await refused(() => quickLog(friend.id, logInput(newMovie(owner.books.id))), 403);
		expect(itemsOf(owner.user.id)).toBe(1);
	});

	it('refuses an item the viewer can’t see', async () => {
		const owner = account();
		const stranger = person();
		const item = createItem(owner.user.id, { categoryId: owner.books.id, title: 'Private' });
		await refused(() => quickLog(stranger.id, logInput({ itemId: item.id })), 404);
		await refused(() => quickItem(stranger.id, item.id), 404);
		expect(logsOf(stranger.id)).toHaveLength(0);
	});
});

describe('what the panel is told', () => {
	it('gives a show’s seasons and next episode, and nothing anyone else wrote', async () => {
		const owner = account();
		const friend = person();
		const item = createItem(owner.user.id, {
			categoryId: owner.tv.id,
			title: 'Ours',
			provider: 'tmdb',
			providerKind: 'tv',
			providerId: newTmdb()
		});
		rawDb().prepare('UPDATE categories SET sealed_scores = 1 WHERE id = ?').run(owner.tv.id);
		addLog(owner.user.id, item.id, { date: '2026-10-01', rating: 90, notes: 'secret log' }, []);
		saveShares(owner.user.id, owner.tv.id, [{ userId: friend.id, role: 'view' }]);
		await quickLog(friend.id, logInput({ itemId: item.id, season: 1, episode: 2 }));

		const info = await quickItem(friend.id, item.id);
		expect(info).toEqual({
			id: item.id,
			title: 'Ours',
			subtitle: null,
			imageUrl: null,
			watch: 'episode',
			tmdbId: item.providerId,
			tracked: true,
			seasons: [
				{ number: 1, aired: 2, episodeCount: 2 },
				{ number: 2, aired: 2, episodeCount: 2 }
			],
			next: { season: 2, episode: 1 }
		});
		expect((await quickItem(owner.user.id, item.id)).next).toEqual({ season: 1, episode: 1 });
	});

	it('still answers when TMDB can’t be reached', async () => {
		const a = account();
		const item = createItem(a.user.id, {
			categoryId: a.tv.id,
			title: 'Offline',
			provider: 'tmdb',
			providerKind: 'tv',
			providerId: newTmdb()
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			})
		);
		expect(await quickItem(a.user.id, item.id)).toMatchObject({ seasons: [], next: null });
	});
});

describe('what the endpoints accept', () => {
	it('wants an item or a whole search result, a real day and whole episodes', () => {
		const ok = { itemId: 1, entryId: 'entry-000000', date: '2026-02-28', rating: 10 };
		expect(logSchema.safeParse(ok).success).toBe(true);
		for (const bad of [
			{ date: '2026-02-30' },
			{ rating: 11 },
			{ season: 1 },
			{ provider: 'tmdb' },
			{ entryId: 'x' }
		]) {
			expect(logSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
		}
		expect(checkinSchema.safeParse({ provider: 'tmdb', kind: 'tv', id: '1' }).success).toBe(false);
		expect(checkinSchema.safeParse({ provider: 'tmdb', kind: 'tv', id: '1/x', categoryId: 1 }).success).toBe(
			false
		);
	});
});
