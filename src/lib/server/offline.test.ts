import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-offline-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { createItem, getItem } = await import('./services/items');
const { saveShares } = await import('./services/access');
const { CATALOG_LIMIT, offlineCatalog } = await import('./services/offline');
const logs = await import('../../routes/api/offline/logs/+server');
const catalogRoute = await import('../../routes/api/offline/catalog/+server');
const { handle } = await import('../../hooks.server');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

function household() {
	const owner = person('Daniel');
	const editor = person('Erin');
	const viewer = person('Vic');
	const outsider = person('Otto');
	const whiskey = createCategoryFromTemplate(owner.id, 'whiskey');
	saveShares(owner.id, whiskey.id, [
		{ userId: editor.id, role: 'edit' },
		{ userId: viewer.id, role: 'view' }
	]);
	const item = createItem(owner.id, { categoryId: whiskey.id, title: 'Lagavulin 16', status: 'wishlist' });
	return { owner, editor, viewer, outsider, whiskey, item };
}

const uid = () => `phone-${Math.random().toString(36).slice(2, 12)}`;

const post = (userId: number, body: unknown) =>
	logs.POST({
		locals: { user: { id: userId } },
		request: new Request('http://localhost/api/offline/logs', { method: 'POST', body: JSON.stringify(body) })
	} as never);

async function call(userId: number, body: unknown) {
	try {
		const res = await post(userId, body);
		return { status: res.status, body: await res.json() };
	} catch (e) {
		return { status: (e as { status: number }).status, body: null };
	}
}

const userLogs = (userId: number, itemId: number) =>
	rawDb()
		.prepare(
			'SELECT date, rating, notes, location, external FROM item_logs WHERE user_id = ? AND item_id = ?'
		)
		.all(userId, itemId) as {
		date: string;
		rating: number | null;
		notes: string | null;
		location: string | null;
		external: string;
	}[];

describe('POST /api/offline/logs', () => {
	it('saves a log like the item page does: rating in tens, planned item moves to done', async () => {
		const h = household();
		const id = uid();
		const r = await call(h.owner.id, {
			id,
			itemId: h.item.id,
			date: '2026-10-01',
			rating: 8,
			notes: 'Smoky',
			location: 'Bar'
		});
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ status: 'saved', itemId: h.item.id });
		const [row] = userLogs(h.owner.id, h.item.id);
		expect(row).toMatchObject({ date: '2026-10-01', rating: 80, notes: 'Smoky', location: 'Bar' });
		expect(JSON.parse(row.external)).toEqual({ offlineId: id });
		const item = getItem(h.owner.id, h.item.id);
		expect(item.status).not.toBe('wishlist');
		expect(item.lastLoggedAt).toBe('2026-10-01');
	});

	it('is idempotent: the same id again does not log twice', async () => {
		const h = household();
		const body = { id: uid(), itemId: h.item.id, date: '2026-10-02' };
		expect((await call(h.owner.id, body)).body.status).toBe('saved');
		const again = await call(h.owner.id, body);
		expect(again).toMatchObject({ status: 200, body: { status: 'duplicate', itemId: h.item.id } });
		expect(userLogs(h.owner.id, h.item.id)).toHaveLength(1);
	});

	it('keeps two logs of the same item on the same day when they have different ids', async () => {
		const h = household();
		await call(h.owner.id, { id: uid(), itemId: h.item.id, date: '2026-10-02' });
		await call(h.owner.id, { id: uid(), itemId: h.item.id, date: '2026-10-02' });
		expect(userLogs(h.owner.id, h.item.id)).toHaveLength(2);
	});

	it("another person's id never counts as a duplicate", async () => {
		const h = household();
		const id = uid();
		await call(h.owner.id, { id, itemId: h.item.id, date: '2026-10-02' });
		const r = await call(h.editor.id, { id, itemId: h.item.id, date: '2026-10-02' });
		expect(r.body.status).toBe('saved');
	});

	it('someone it is shared with logs their own progress, even to view', async () => {
		const h = household();
		const r = await call(h.viewer.id, { id: uid(), itemId: h.item.id, date: '2026-10-03', rating: 5 });
		expect(r.status).toBe(200);
		expect(userLogs(h.viewer.id, h.item.id)).toHaveLength(1);
		expect(userLogs(h.owner.id, h.item.id)).toHaveLength(0);
		// Their rating and status are theirs, not the owner's
		expect(getItem(h.owner.id, h.item.id).status).toBe('wishlist');
		expect(getItem(h.viewer.id, h.item.id).status).not.toBeNull();
	});

	it('404 for an item that is gone or not theirs to see', async () => {
		const h = household();
		expect((await call(h.outsider.id, { id: uid(), itemId: h.item.id, date: '2026-10-01' })).status).toBe(
			404
		);
		expect((await call(h.owner.id, { id: uid(), itemId: 999999, date: '2026-10-01' })).status).toBe(404);
	});

	it('400 for anything that is not a valid log', async () => {
		const h = household();
		const ok = { id: uid(), itemId: h.item.id, date: '2026-10-01' };
		for (const bad of [
			{ ...ok, date: 'yesterday' },
			{ ...ok, date: '2026-13-45' },
			{ ...ok, id: 'x' },
			{ ...ok, rating: 11 },
			{ ...ok, itemId: undefined },
			{ ...ok, newItem: { title: 'Both', categoryId: h.whiskey.id } },
			{ id: uid(), date: '2026-10-01', newItem: { title: '  ', categoryId: h.whiskey.id } }
		]) {
			expect((await call(h.owner.id, bad)).status).toBe(400);
		}
		expect((await call(h.owner.id, null)).status).toBe(400);
		expect(userLogs(h.owner.id, h.item.id)).toHaveLength(0);
	});

	it('409 when the entry was made for someone else', async () => {
		const h = household();
		const r = await call(h.owner.id, {
			id: uid(),
			userId: h.editor.id,
			itemId: h.item.id,
			date: '2026-10-01'
		});
		expect(r.status).toBe(409);
		expect(userLogs(h.owner.id, h.item.id)).toHaveLength(0);
	});

	describe('something new', () => {
		it('creates the item with only a title, then logs it', async () => {
			const h = household();
			const r = await call(h.owner.id, {
				id: uid(),
				newItem: { title: ' Ardbeg 10 ', categoryId: h.whiskey.id },
				date: '2026-10-04',
				rating: 9
			});
			expect(r.status).toBe(200);
			const item = getItem(h.owner.id, r.body.itemId);
			expect(item).toMatchObject({ title: 'Ardbeg 10', categoryId: h.whiskey.id, userId: h.owner.id });
			expect(item.status).not.toBeNull(); // promoted to done by the log
			expect(userLogs(h.owner.id, item.id)[0]).toMatchObject({ date: '2026-10-04', rating: 90 });
		});

		it('sending it again neither duplicates the log nor the item', async () => {
			const h = household();
			const body = {
				id: uid(),
				newItem: { title: 'Ardbeg 10', categoryId: h.whiskey.id },
				date: '2026-10-04'
			};
			const first = await call(h.owner.id, body);
			const second = await call(h.owner.id, body);
			expect(second.body).toMatchObject({ status: 'duplicate', itemId: first.body.itemId });
			const count = rawDb()
				.prepare('SELECT COUNT(*) AS n FROM items WHERE title = ? AND category_id = ?')
				.get('Ardbeg 10', h.whiskey.id) as { n: number };
			expect(count.n).toBe(1);
		});

		it('two entries for the same new thing share one item but keep both logs', async () => {
			const h = household();
			const a = await call(h.owner.id, {
				id: uid(),
				newItem: { title: 'Talisker', categoryId: h.whiskey.id },
				date: '2026-10-04'
			});
			const b = await call(h.owner.id, {
				id: uid(),
				newItem: { title: 'talisker', categoryId: h.whiskey.id },
				date: '2026-10-04'
			});
			expect(b.body.itemId).toBe(a.body.itemId);
			expect(userLogs(h.owner.id, a.body.itemId)).toHaveLength(2);
		});

		it('an editor adds it to the shared list; its owner keeps the item', async () => {
			const h = household();
			const r = await call(h.editor.id, {
				id: uid(),
				newItem: { title: 'Laphroaig', categoryId: h.whiskey.id },
				date: '2026-10-05'
			});
			expect(r.status).toBe(200);
			expect(getItem(h.editor.id, r.body.itemId).userId).toBe(h.owner.id);
			expect(userLogs(h.editor.id, r.body.itemId)).toHaveLength(1);
		});

		it('403 in a list shared only to view, 404 in a list that is not theirs; nothing is created', async () => {
			const h = household();
			const view = await call(h.viewer.id, {
				id: uid(),
				newItem: { title: 'Sneaky', categoryId: h.whiskey.id },
				date: '2026-10-05'
			});
			expect(view.status).toBe(403);
			const out = await call(h.outsider.id, {
				id: uid(),
				newItem: { title: 'Sneaky', categoryId: h.whiskey.id },
				date: '2026-10-05'
			});
			expect(out.status).toBe(404);
			const count = rawDb().prepare('SELECT COUNT(*) AS n FROM items WHERE title = ?').get('Sneaky') as {
				n: number;
			};
			expect(count.n).toBe(0);
		});
	});
});

describe("a phone log with the list's own fields", () => {
	function withServe() {
		const h = household();
		db()
			.insert(schema.fieldDefinitions)
			.values({
				categoryId: h.whiskey.id,
				scope: 'log',
				key: 'serve',
				label: 'Served',
				type: 'multiselect',
				options: ['Neat', 'Water', 'Ice'],
				sortOrder: 90
			})
			.run();
		return h;
	}
	const customOf = (userId: number, itemId: number) =>
		(
			rawDb()
				.prepare('SELECT custom FROM item_logs WHERE user_id = ? AND item_id = ?')
				.all(userId, itemId) as { custom: string }[]
		).map((r) => JSON.parse(r.custom));

	it('saves them, every value of a pick-several one, and only once', async () => {
		const h = withServe();
		const body = {
			id: uid(),
			itemId: h.item.id,
			date: '2026-10-01',
			custom: { lf_nose: ['Smoke'], lf_serve: ['Neat', 'Water'] }
		};
		expect((await call(h.owner.id, body)).body.status).toBe('saved');
		expect((await call(h.owner.id, body)).body.status).toBe('duplicate');
		expect(customOf(h.owner.id, h.item.id)).toEqual([{ nose: 'Smoke', serve: ['Neat', 'Water'] }]);
	});

	it('an entry without them still saves', async () => {
		const h = withServe();
		expect((await call(h.owner.id, { id: uid(), itemId: h.item.id, date: '2026-10-01' })).status).toBe(200);
		expect(customOf(h.owner.id, h.item.id)).toEqual([{}]);
	});

	it('leaves out only a field whose value no longer fits, and keeps the log', async () => {
		const h = withServe();
		rawDb()
			.prepare("UPDATE field_definitions SET type = 'number' WHERE category_id = ? AND key = 'nose'")
			.run(h.whiskey.id);
		const r = await call(h.owner.id, {
			id: uid(),
			itemId: h.item.id,
			date: '2026-10-01',
			notes: 'Keep me',
			custom: { lf_nose: ['Smoke'], lf_palate: ['Salt'] }
		});
		expect(r.status).toBe(200);
		expect(userLogs(h.owner.id, h.item.id)[0].notes).toBe('Keep me');
		expect(customOf(h.owner.id, h.item.id)).toEqual([{ palate: 'Salt' }]);
	});

	it('takes nothing but lf_ fields, within limits, and keeps the log when they are not', async () => {
		const h = withServe();
		const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`lf_f${i}`, ['x']]));
		for (const custom of [
			{ log_date: ['1999-01-01'] },
			{ lf_nose: ['x'.repeat(20001)] },
			{ lf_nose: 'Smoke' },
			many
		]) {
			const item = createItem(h.owner.id, { categoryId: h.whiskey.id, title: uid() });
			const r = await call(h.owner.id, { id: uid(), itemId: item.id, date: '2026-10-01', custom });
			expect(r.status).toBe(200);
			expect(userLogs(h.owner.id, item.id)[0].date).toBe('2026-10-01');
			expect(customOf(h.owner.id, item.id)).toEqual([{}]);
		}
	});

	it('still answers 400 when something other than those fields is wrong', async () => {
		const h = withServe();
		const r = await call(h.owner.id, {
			id: uid(),
			itemId: h.item.id,
			date: 'yesterday',
			custom: { lf_nose: ['Smoke'] }
		});
		expect(r.status).toBe(400);
	});
});

describe('GET /api/offline/catalog', () => {
	const get = async (userId: number) =>
		(await catalogRoute.GET({ locals: { user: { id: userId } } } as never)).json();

	it('has only titles and list names of lists the person can log in', async () => {
		const h = household();
		const own = createCategoryFromTemplate(h.viewer.id, 'movies');
		createItem(h.viewer.id, { categoryId: own.id, title: 'Heat', description: 'secret' });
		const body = await get(h.viewer.id);
		expect(body.userId).toBe(h.viewer.id);
		const titles = body.items.map((i: { title: string }) => i.title);
		expect(titles).toContain('Heat');
		expect(titles).toContain('Lagavulin 16'); // shared with them to view: they can still log it
		const lag = body.items.find((i: { title: string }) => i.title === 'Lagavulin 16');
		expect(Object.keys(lag).sort()).toEqual(['id', 'listId', 'listName', 'title']);
		expect(lag.listName).toContain("Daniel's");
		expect(JSON.stringify(body)).not.toContain('secret');
		expect(body.lists.find((l: { id: number }) => l.id === h.whiskey.id)).toMatchObject({ canAdd: false });
	});

	it('is empty for someone with no lists, and never shows a list that is not theirs', async () => {
		const h = household();
		const body = await get(h.outsider.id);
		expect(body.items).toEqual([]);
		expect(body.lists).toEqual([]);
	});

	it('marks which lists can take new items', async () => {
		const h = household();
		const body = await get(h.editor.id);
		expect(body.lists.find((l: { id: number }) => l.id === h.whiskey.id)).toMatchObject({ canAdd: true });
	});

	it('is capped, newest first', () => {
		const o = person('Cap');
		const c = createCategoryFromTemplate(o.id, 'movies');
		const insert = rawDb().prepare(
			'INSERT INTO items (user_id, category_id, title, custom, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
		);
		rawDb().transaction(() => {
			for (let i = 0; i < CATALOG_LIMIT + 5; i++)
				insert.run(o.id, c.id, `Film ${i}`, '{}', 1000 + i, 1000 + i);
		})();
		const cat = offlineCatalog(o.id);
		expect(cat.items).toHaveLength(CATALOG_LIMIT);
		expect(cat.truncated).toBe(true);
		expect(cat.items[0].title).toBe(`Film ${CATALOG_LIMIT + 4}`);
	});
});

describe('signed out', () => {
	const asVisitor = (method: string, path: string) =>
		handle({
			event: {
				request: new Request(`http://localhost${path}`, { method, headers: { origin: 'http://localhost' } }),
				url: new URL(`http://localhost${path}`),
				cookies: { get: () => undefined, delete: () => {}, set: () => {} },
				locals: {}
			},
			resolve: async () => new Response('ok')
		} as never);

	it('gets a 401 from both endpoints', async () => {
		for (const [m, p] of [
			['POST', '/api/offline/logs'],
			['GET', '/api/offline/catalog']
		]) {
			const res = await asVisitor(m, p);
			expect(res.status).toBe(401);
		}
	});

	it('can open the offline page', async () => {
		const res = await asVisitor('GET', '/offline');
		expect(res.status).toBe(200);
	});
});
