import { describe, expect, it, vi } from 'vitest';
import { groupBy, imagesByItem } from './export';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-export-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const access = await import('./services/access');
const { GET } = await import('../../routes/(app)/settings/export/+server');

describe('export grouping', () => {
	it('matches filtering every photo and log for every item', () => {
		// A fixed pseudo-random sequence, so a failure can be repeated
		let seed = 7;
		const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const itemIds = Array.from({ length: 30 }, (_, i) => i + 1);
		const logs = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, itemId: 1 + next(30) }));
		const images = Array.from({ length: 200 }, (_, i) => ({
			id: i + 1,
			itemId: next(3) === 0 ? null : 1 + next(30),
			// Some point at a log that isn't among these (someone else's)
			logId: next(3) === 0 ? null : 1 + next(140)
		}));

		const byItem = imagesByItem(images, logs);
		const logsOf = groupBy(logs, (l) => l.itemId);
		for (const id of itemIds) {
			expect(byItem.get(id) ?? []).toEqual(
				images.filter((im) => im.itemId === id || logs.some((l) => l.id === im.logId && l.itemId === id))
			);
			expect(logsOf.get(id) ?? []).toEqual(logs.filter((l) => l.itemId === id));
		}
	});
});

describe('settings export', () => {
	const person = (username: string) =>
		db()
			.insert(schema.users)
			.values({ username, displayName: username, passwordHash: 'x' })
			.returning()
			.get();
	const log = (userId: number, itemId: number, date: string) =>
		db().insert(schema.itemLogs).values({ userId, itemId, date }).returning().get();
	const photo = (userId: number, on: { itemId?: number; logId?: number }) =>
		db()
			.insert(schema.images)
			.values({ userId, ...on, kind: 'url_link', sourceUrl: 'https://example.com/a.jpg' })
			.returning()
			.get().id;
	const episode = (userId: number, itemId: number, number: number) =>
		db().insert(schema.episodeWatches).values({ userId, itemId, season: 1, episode: number }).run();

	type Exported = {
		tags?: string[];
		title: string;
		logs: { id: number; images?: { id: number }[] }[];
		episodes: { episode: number; itemId?: number }[];
		images?: { id: number }[];
	};
	const ids = (rows: { id: number }[] = []) => rows.map((r) => r.id);

	it('puts photos, logs, tags and episodes on their items, in order, and on shared lists', async () => {
		const me = person('exporter');
		const friend = person('friend');
		const mine = categories.createCategoryFromTemplate(me.id, 'movies');
		const theirs = categories.createCategoryFromTemplate(friend.id, 'movies');
		access.saveShares(friend.id, theirs.id, [{ userId: me.id, role: 'view' }]);
		const a = items.createItem(me.id, { categoryId: mine.id, title: 'A' }, ['one', 'two']);
		const b = items.createItem(me.id, { categoryId: mine.id, title: 'B' });
		const shared = items.createItem(friend.id, { categoryId: theirs.id, title: 'Shared' });

		const a1 = log(me.id, a.id, '2025-01-02');
		const b1 = log(me.id, b.id, '2025-01-01');
		const a2 = log(me.id, a.id, '2025-01-01');
		const s1 = log(me.id, shared.id, '2025-02-01');
		const onLog = photo(me.id, { logId: a2.id });
		const onItem = photo(me.id, { itemId: a.id });
		const onBoth = photo(me.id, { itemId: a.id, logId: a1.id });
		// On one item and on another's log: listed under both
		const split = photo(me.id, { itemId: b.id, logId: a1.id });
		const onShared = photo(me.id, { logId: s1.id });
		episode(me.id, a.id, 2);
		episode(me.id, shared.id, 3);
		episode(me.id, a.id, 1);

		const res = await GET({
			locals: { user: { id: me.id, username: me.username, displayName: me.displayName } }
		} as never);
		const out = (await res.json()) as { items: Exported[]; sharedWithMe: { items: Exported[] }[] };
		const [first, second] = ['A', 'B'].map((t) => out.items.find((i) => i.title === t)!);

		expect(first.tags).toEqual(['one', 'two']);
		// In the order the logs query returns them (by date here)
		expect(ids(first.logs)).toEqual([a2.id, a1.id]);
		expect(first.episodes.map((e) => e.episode)).toEqual([2, 1]);
		expect(first.episodes[0]).not.toHaveProperty('itemId');
		expect(ids(first.images)).toEqual([onLog, onItem, onBoth, split]);
		expect(second.tags).toEqual([]);
		expect(ids(second.logs)).toEqual([b1.id]);
		expect(second.episodes).toEqual([]);
		expect(ids(second.images)).toEqual([split]);

		const [theirItem] = out.sharedWithMe[0].items;
		expect(theirItem.title).toBe('Shared');
		expect(ids(theirItem.logs)).toEqual([s1.id]);
		expect(ids(theirItem.logs[0].images)).toEqual([onShared]);
		expect(theirItem.episodes.map((e) => e.episode)).toEqual([3]);
	});
});
