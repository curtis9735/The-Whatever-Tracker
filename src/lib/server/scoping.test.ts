import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate, getCategoryById, listCategories } = await import('./services/categories');
const items = await import('./services/items');
const { searchLocal } = await import('./search/local');
const yam = await import('./import/yamtrack');

function makeUser(username: string) {
	return db()
		.insert(schema.users)
		.values({ username, displayName: username, passwordHash: 'x' })
		.returning()
		.get();
}

async function expectStatus(fn: () => unknown, status: number) {
	try {
		await fn();
	} catch (e) {
		expect((e as { status?: number }).status).toBe(status);
		return;
	}
	throw new Error('expected an error');
}

describe('per-user data isolation', () => {
	let alice: { id: number };
	let bob: { id: number };
	let catId: number;
	let itemId: number;
	let imageId: number;

	beforeAll(async () => {
		alice = makeUser('alice');
		bob = makeUser('bob');
		const cat = createCategoryFromTemplate(alice.id, 'whiskey');
		catId = cat.id;
		const item = items.createItem(
			alice.id,
			{ categoryId: cat.id, title: 'Lagavulin 16', status: 'wishlist', custom: { distillery: 'Lagavulin' } },
			['peated']
		);
		itemId = item.id;
		const img = await items.addImage(
			alice.id,
			{ itemId },
			{ type: 'url', url: 'https://example.com/bottle.jpg', linkOnly: true }
		);
		imageId = img.id;
	});

	it('counts items per list', () => {
		const counts = Object.fromEntries(listCategories(alice.id).map((c) => [c.name, c.itemCount]));
		expect(counts).toEqual({ Whiskey: 1 });
	});

	it('the owner can find and read their item', () => {
		expect(searchLocal(alice.id, 'lagav').map((h) => h.id)).toEqual([itemId]);
		expect(searchLocal(alice.id, 'peated').map((h) => h.id)).toEqual([itemId]);
		expect(items.getItemDetail(alice.id, itemId).item.title).toBe('Lagavulin 16');
	});

	it('another user cannot see, search, list or touch it', async () => {
		expect(searchLocal(bob.id, 'lagav')).toEqual([]);
		expect(listCategories(bob.id)).toEqual([]);
		await expectStatus(() => items.getItemDetail(bob.id, itemId), 404);
		await expectStatus(() => getCategoryById(bob.id, catId), 404);
		await expectStatus(() => items.updateItem(bob.id, itemId, { title: 'pwned' }), 404);
		await expectStatus(() => items.addLog(bob.id, itemId, { date: '2026-01-01' }, []), 404);
		await expectStatus(() => items.deleteImage(bob.id, imageId), 404);
		await expectStatus(() => items.deleteItem(bob.id, itemId), 404);
		await expectStatus(() => items.createItem(bob.id, { categoryId: catId, title: 'Sneaky' }), 404);
		const { rows } = items.listItems(bob.id, catId, [], {});
		expect(rows).toEqual([]);
		expect(items.getItemDetail(alice.id, itemId).item.title).toBe('Lagavulin 16');
	});

	it('logging a planned item moves it to the first "done" status', () => {
		const { category } = getCategoryById(alice.id, catId);
		items.addLog(alice.id, itemId, { date: '2026-02-03', rating: 88, notes: 'smoky' }, category.statuses);
		const detail = items.getItemDetail(alice.id, itemId);
		expect(detail.item.status).toBe('finished');
		expect(detail.item.lastLoggedAt).toBe('2026-02-03');
		expect(searchLocal(alice.id, 'smoky').map((h) => h.id)).toEqual([itemId]);
	});
});

describe('Yamtrack import (database)', () => {
	const csv = [
		'media_id,source,media_type,title,image,season_number,episode_number,score,progress,status,start_date,end_date,notes',
		'438631,tmdb,movie,Dune,https://image.tmdb.org/t/p/w500/d5NX.jpg,,,8.5,1,Completed,,2021-10-22,',
		'1399,tmdb,season,Game of Thrones,,1,,9,10,Completed,2019-01-01,2019-01-20,',
		'1399,tmdb,episode,Game of Thrones,,1,10,,,,,2019-01-20,'
	].join('\n');

	it('creates lists, items and logs, and is idempotent', () => {
		const user = makeUser('carol');
		const plan = yam.planYamtrackImport(csv);
		const first = yam.applyYamtrackImport(user.id, plan);
		expect(first).toMatchObject({ created: 2, updated: 0, logsAdded: 2, episodesAdded: 1 });
		expect(first.createdCategories.sort()).toEqual(['Movies', 'TV Shows']);

		const again = yam.applyYamtrackImport(user.id, yam.planYamtrackImport(csv));
		expect(again).toMatchObject({
			created: 0,
			updated: 2,
			logsAdded: 0,
			episodesAdded: 0,
			createdCategories: []
		});

		const hits = searchLocal(user.id, 'thrones');
		expect(hits).toHaveLength(1);
		const got = items.getItemDetail(user.id, hits[0].id);
		// A show from TMDB gets the episode itself as watched, not typed-in progress
		expect(got.item.custom).toEqual({});
		expect(
			rawDb()
				.prepare('SELECT season, episode, watched_at FROM episode_watches WHERE item_id = ?')
				.all(got.item.id)
		).toEqual([{ season: 1, episode: 10, watched_at: '2019-01-20' }]);
		expect(got.item.status).toBe('completed');
	});

	it('keeps a status they already have, and fills in an empty one', () => {
		const user = makeUser('yamstatus');
		yam.applyYamtrackImport(user.id, yam.planYamtrackImport(csv));
		const itemId = searchLocal(user.id, 'dune')[0].id;
		const status = () => items.getItem(user.id, itemId).status;
		const setStatus = (value: string | null) =>
			db().update(schema.items).set({ status: value }).where(eq(schema.items.id, itemId)).run();
		const reimport = () => yam.applyYamtrackImport(user.id, yam.planYamtrackImport(csv));

		setStatus('dropped');
		reimport();
		expect(status()).toBe('dropped');

		setStatus(null);
		reimport();
		expect(status()).toBe('completed');
	});

	const header =
		'media_id,source,media_type,title,image,season_number,episode_number,score,progress,status,start_date,end_date,notes';
	const importRows = (userId: number, ...rows: string[]) =>
		yam.applyYamtrackImport(userId, yam.planYamtrackImport([header, ...rows].join('\n')));
	const logsOf = (userId: number) =>
		db()
			.select()
			.from(schema.itemLogs)
			.where(eq(schema.itemLogs.userId, userId))
			.orderBy(schema.itemLogs.id)
			.all();
	const itemOf = (userId: number) =>
		db().select().from(schema.items).where(eq(schema.items.userId, userId)).get()!;
	const setNote = (id: number, notes: string) =>
		db().update(schema.itemLogs).set({ notes }).where(eq(schema.itemLogs.id, id)).run();
	const film = '438631,tmdb,movie,Dune,,,,8.5,1,Completed,,2024-03-01,IMAX!';

	it('does not log the same day twice after the note was edited', () => {
		const user = makeUser('yamedit');
		importRows(user.id, film);
		setNote(logsOf(user.id)[0].id, 'IMAX! With Sam');
		expect(importRows(user.id, film).logsAdded).toBe(0);
		expect(logsOf(user.id).map((l) => l.notes)).toEqual(['IMAX! With Sam']);
	});

	it('leaves a day that already has a log with its own note at one log', () => {
		const user = makeUser('yamhand');
		importRows(user.id, '438631,tmdb,movie,Dune,,,,,1,Completed,,,');
		db()
			.insert(schema.itemLogs)
			.values({ itemId: itemOf(user.id).id, userId: user.id, date: '2024-03-01', notes: 'Mine' })
			.run();
		expect(importRows(user.id, film).logsAdded).toBe(0);
		expect(logsOf(user.id)).toMatchObject([{ notes: 'Mine', rating: 90 }]);
	});

	it('keeps separate seasons finished on the same day apart, also after an edit', () => {
		const user = makeUser('yamseason');
		const rows = [
			'1399,tmdb,tv,Game of Thrones,,,,,20,Completed,,2019-01-20,Loved it',
			'1399,tmdb,season,Game of Thrones,,1,,9,10,Completed,,2019-01-20,',
			'1399,tmdb,season,Game of Thrones,,2,,8,10,Completed,,2019-01-20,'
		];
		expect(importRows(user.id, ...rows).logsAdded).toBe(3);
		for (const l of logsOf(user.id)) setNote(l.id, `${l.notes}, edited`);
		expect(importRows(user.id, ...rows).logsAdded).toBe(0);
		expect(logsOf(user.id)).toHaveLength(3);
	});

	it('gives an item on another list a status that list has', () => {
		const user = makeUser('yamother');
		createCategoryFromTemplate(user.id, 'movies');
		const second = createCategoryFromTemplate(user.id, 'movies');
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
		db()
			.insert(schema.items)
			.values({
				userId: user.id,
				categoryId: second.id,
				title: 'Dune',
				status: null,
				custom: {},
				provider: 'tmdb',
				providerKind: 'movie',
				providerId: '438631'
			})
			.run();
		importRows(user.id, film);
		expect(itemOf(user.id).status).toBe('seen');
	});
});
