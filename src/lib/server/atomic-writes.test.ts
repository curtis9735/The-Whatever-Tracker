import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// Multi-step writes are all-or-nothing: each test makes a later statement fail with a SQLite trigger
// and checks that nothing from the earlier statements was kept.

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-atomic-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const merge = await import('./services/merge');
const { applyPlan, kindsOf, previewPlan, resolveOptions } = await import('./import/plan');
const { jobStatus, startApply } = await import('./import/jobs');
const { cfg } = await import('./config');
const { applySheetTable, listContext } = await import('./import/sheet');
const { applyYamtrackImport, planYamtrackImport } = await import('./import/yamtrack');
const { guessMapping } = await import('$lib/import/sheet');
const { parseTable } = await import('$lib/import/table');

let n = 0;
function person(name = 'Daniel') {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

/** Runs `fn` with a trigger that aborts with "boom" when the SQL `event` happens, then removes it */
async function failing<T>(event: string, fn: () => Promise<T> | T) {
	const name = `boom_${++n}`;
	rawDb().exec(`CREATE TRIGGER ${name} ${event} BEGIN SELECT RAISE(ABORT, 'boom'); END`);
	try {
		return await fn();
	} finally {
		rawDb().exec(`DROP TRIGGER ${name}`);
	}
}

const count = (sql: string, ...args: unknown[]) =>
	(
		rawDb()
			.prepare(sql)
			.get(...args) as { n: number }
	).n;
const log = (userId: number, itemId: number, date: string) =>
	db().insert(schema.itemLogs).values({ itemId, userId, date }).returning().get();

describe('merging', () => {
	function setup() {
		const owner = person();
		const list = categories.createCategoryFromTemplate(owner.id, 'movies');
		const make = (title: string, tags: string[] = []) =>
			items.createItem(owner.id, { categoryId: list.id, title }, tags);
		return { owner, list, make };
	}

	it('a failure after the logs and tags moved puts everything back', async () => {
		const h = setup();
		const keep = h.make('Up');
		const drop = h.make('Up', ['pixar']);
		log(h.owner.id, drop.id, '2024-01-01');
		await failing(`BEFORE UPDATE ON items WHEN new.id = ${keep.id}`, () => {
			expect(() => merge.mergeItems(h.owner.id, keep.id, drop.id)).toThrow('boom');
		});
		expect(count('SELECT COUNT(*) AS n FROM items WHERE id = ?', drop.id)).toBe(1);
		expect(count('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ?', drop.id)).toBe(1);
		expect(count('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ?', keep.id)).toBe(0);
		expect(count('SELECT COUNT(*) AS n FROM item_tags WHERE item_id = ?', keep.id)).toBe(0);
	});

	it('a group where the last one fails merges none of them', async () => {
		const h = setup();
		const keep = h.make('Up');
		const b = h.make('Up');
		const c = h.make('Up');
		log(h.owner.id, b.id, '2024-01-01');
		log(h.owner.id, c.id, '2024-02-02');
		await failing(`BEFORE DELETE ON items WHEN old.id = ${c.id}`, () => {
			expect(() => merge.mergeGroup(h.owner.id, keep.id, [b.id, c.id])).toThrow('boom');
		});
		for (const id of [keep.id, b.id, c.id])
			expect(count('SELECT COUNT(*) AS n FROM items WHERE id = ?', id)).toBe(1);
		expect(count('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ?', b.id)).toBe(1);
		expect(count('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ?', c.id)).toBe(1);
		expect(count('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ?', keep.id)).toBe(0);
	});
});

describe('saving an item', () => {
	function setup() {
		const owner = person();
		const list = categories.createCategoryFromTemplate(owner.id, 'movies');
		return { owner, list };
	}
	const titled = (t: string) => count('SELECT COUNT(*) AS n FROM items WHERE title = ?', t);

	it('creating one with a tag that fails saves no item', async () => {
		const h = setup();
		await failing(`BEFORE INSERT ON tags WHEN new.name = 'bad'`, () => {
			expect(() => items.createItem(h.owner.id, { categoryId: h.list.id, title: 'Ghost' }, ['bad'])).toThrow(
				'boom'
			);
		});
		expect(titled('Ghost')).toBe(0);
	});

	it('creating one on a shared list saves neither the item nor the creator’s own progress', async () => {
		const h = setup();
		const editor = person('Erin');
		const { saveShares } = await import('./services/access');
		saveShares(h.owner.id, h.list.id, [{ userId: editor.id, role: 'edit' }]);
		await failing(`BEFORE INSERT ON item_progress`, () => {
			expect(() =>
				items.createItem(editor.id, { categoryId: h.list.id, title: 'Shared ghost', status: 'watched' })
			).toThrow('boom');
		});
		expect(titled('Shared ghost')).toBe(0);
	});

	it('editing with a tag that fails keeps the old details', async () => {
		const h = setup();
		const item = items.createItem(h.owner.id, { categoryId: h.list.id, title: 'Before' }, ['old']);
		await failing(`BEFORE INSERT ON tags WHEN new.name = 'bad'`, () => {
			expect(() => items.updateItem(h.owner.id, item.id, { title: 'After' }, ['bad'])).toThrow('boom');
		});
		expect(titled('After')).toBe(0);
		expect(titled('Before')).toBe(1);
		expect(items.getItemTags(item.id)).toEqual(['old']);
	});

	it('adding a photo whose cover update fails saves no photo', async () => {
		const h = setup();
		const item = items.createItem(h.owner.id, { categoryId: h.list.id, title: 'Pic' });
		await failing(`BEFORE UPDATE OF cover_image_id ON items`, async () => {
			await expect(
				items.addImage(
					h.owner.id,
					{ itemId: item.id },
					{ type: 'url', url: 'https://example.com/a.jpg', linkOnly: true }
				)
			).rejects.toThrow('boom');
		});
		expect(count('SELECT COUNT(*) AS n FROM images WHERE item_id = ?', item.id)).toBe(0);
	});

	it('deleting a photo whose cover reset fails keeps the photo', async () => {
		const h = setup();
		const item = items.createItem(h.owner.id, { categoryId: h.list.id, title: 'Pic2' });
		const img = await items.addImage(
			h.owner.id,
			{ itemId: item.id },
			{ type: 'url', url: 'https://example.com/b.jpg', linkOnly: true }
		);
		await failing(`BEFORE UPDATE OF cover_image_id ON items`, async () => {
			await expect(items.deleteImage(h.owner.id, img.id)).rejects.toThrow('boom');
		});
		expect(count('SELECT COUNT(*) AS n FROM images WHERE id = ?', img.id)).toBe(1);
	});
});

describe('importing', () => {
	const movie = (i: number, extra: Record<string, unknown> = {}) => ({
		key: `m${i}`,
		kind: 'movie',
		title: `Film ${i}`,
		year: 2000,
		imageUrl: null,
		externalUrl: null,
		ref: { provider: 'tmdb', providerKind: 'movie', providerId: String(1000 + i) },
		done: true,
		planned: false,
		rating: null,
		notes: null,
		tags: [] as string[],
		logs: [{ date: '2020-01-01', rating: null, notes: null }],
		episodes: [],
		sourceTitle: `Film ${i}`,
		...extra
	});
	const plan = (list: ReturnType<typeof movie>[]) => ({ source: 'test', items: list, warnings: [] });
	const lists = (userId: number) => count('SELECT COUNT(*) AS n FROM categories WHERE user_id = ?', userId);
	const films = (userId: number) => count('SELECT COUNT(*) AS n FROM items WHERE user_id = ?', userId);

	it('a plan that fails in its first chunk leaves no items and no new list', async () => {
		const user = person();
		const p = plan([movie(1), movie(2, { tags: ['seen'] })]);
		const options = resolveOptions(user.id, kindsOf(p), {}, false);
		await failing(`BEFORE INSERT ON item_logs WHEN new.date = '2020-01-01'`, async () => {
			await expect(applyPlan(user.id, p, options)).rejects.toThrow('boom');
		});
		expect(films(user.id)).toBe(0);
		expect(lists(user.id)).toBe(0);
		expect(count('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?', user.id)).toBe(0);
	});

	it('a chunk whose tags fail keeps none of its items, and a re-run finishes without repeats', async () => {
		const user = person();
		// 41 items = a full chunk of 40, then one more with a tag that fails
		const all = Array.from({ length: 41 }, (_, i) => movie(i, i === 40 ? { tags: ['bad'] } : {}));
		const p = plan(all);
		const options = resolveOptions(user.id, kindsOf(p), {}, false);
		await failing(`BEFORE INSERT ON tags WHEN new.name = 'bad'`, async () => {
			await expect(applyPlan(user.id, p, options)).rejects.toThrow('boom');
		});
		// The first chunk was saved whole; the failing one left nothing, not even its item
		expect(films(user.id)).toBe(40);
		expect(count('SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND title = ?', user.id, 'Film 40')).toBe(
			0
		);

		// Run again into the list it made: what is there is skipped, the rest is added
		const listId = (
			rawDb().prepare('SELECT id FROM categories WHERE user_id = ?').get(user.id) as { id: number }
		).id;
		const again = await applyPlan(user.id, p, resolveOptions(user.id, kindsOf(p), { movie: listId }, false));
		expect(again.kinds[0]).toMatchObject({ newItems: 1, existingItems: 40 });
		expect(films(user.id)).toBe(41);
		expect(count('SELECT COUNT(*) AS n FROM item_logs')).toBeGreaterThanOrEqual(41);
		expect(
			count(
				'SELECT COUNT(*) AS n FROM item_logs l JOIN items i ON i.id = l.item_id WHERE i.user_id = ?',
				user.id
			)
		).toBe(41);
	});

	/** A matched upload, as the upload step leaves it for startApply */
	function upload(userId: number, p: ReturnType<typeof plan>) {
		const token = randomUUID();
		mkdirSync(cfg().tmpDir, { recursive: true });
		writeFileSync(path.join(cfg().tmpDir, `import-u${userId}-${token}.plan.json`), JSON.stringify(p));
		return token;
	}
	async function applyJob(userId: number, token: string) {
		await startApply(userId, token, { movie: 'new' }, false);
		for (;;) {
			const s = await jobStatus(userId, token);
			if (s.state !== 'importing') return s.state;
			await new Promise((r) => setTimeout(r, 5));
		}
	}

	it('running a half-finished import again goes on in the list it made, for that upload only', async () => {
		const user = person();
		const p = plan(Array.from({ length: 41 }, (_, i) => movie(i, i === 40 ? { tags: ['late'] } : {})));
		const token = upload(user.id, p);
		// The first chunk fails: nothing was made, so 'new' still stands. Then the second one fails, twice.
		await failing(`BEFORE INSERT ON item_logs`, async () => {
			expect(await applyJob(user.id, token)).toBe('error');
		});
		expect(lists(user.id)).toBe(0);
		await failing(`BEFORE INSERT ON tags WHEN new.name = 'late'`, async () => {
			expect(await applyJob(user.id, token)).toBe('error');
			expect(await applyJob(user.id, token)).toBe('error');
		});
		expect(await applyJob(user.id, token)).toBe('done');
		expect(lists(user.id)).toBe(1);
		expect(films(user.id)).toBe(41);

		// Another upload that asks for a new list gets one
		expect(await applyJob(user.id, upload(user.id, plan([movie(99)])))).toBe('done');
		expect(lists(user.id)).toBe(2);
	});

	it('a preview writes no tags', async () => {
		const user = person();
		await applyPlan(user.id, plan([movie(1)]), resolveOptions(user.id, ['movie'], {}, false));
		previewPlan(user.id, plan([movie(1, { tags: ['dry'] }), movie(2, { tags: ['dry'] })]));
		expect(count('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?', user.id)).toBe(0);
		expect(films(user.id)).toBe(1);
	});

	it('a sheet import whose tags fail saves no rows', async () => {
		const user = person();
		const list = categories.createCategoryFromTemplate(user.id, 'whiskey');
		const text = 'Whiskey Name\tTags\nA\tgift\nB\tbad';
		const mapping = guessMapping(parseTable(text), listContext(user.id, list.id));
		await failing(`BEFORE INSERT ON tags WHEN new.name = 'bad'`, () => {
			expect(() => applySheetTable(user.id, list.id, parseTable(text), mapping, [])).toThrow('boom');
		});
		expect(count('SELECT COUNT(*) AS n FROM items WHERE category_id = ?', list.id)).toBe(0);
		expect(count('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?', user.id)).toBe(0);
	});

	it('a Yamtrack import that fails creates no items and no new lists', async () => {
		const user = person();
		const csv = [
			'media_id,source,media_type,title,image,season_number,episode_number,score,progress,status,start_date,end_date,notes,created_at,progressed_at',
			'438631,tmdb,movie,Dune,,,,8.5,1,Completed,,2021-10-22 20:00:00+00:00,,2021-10-22,2021-10-22'
		].join('\n');
		await failing(`BEFORE INSERT ON item_logs`, () => {
			expect(() => applyYamtrackImport(user.id, planYamtrackImport(csv))).toThrow('boom');
		});
		expect(films(user.id)).toBe(0);
		expect(lists(user.id)).toBe(0);
		// …and it works once the fault is gone
		expect(applyYamtrackImport(user.id, planYamtrackImport(csv))).toMatchObject({ created: 1 });
	});
});
