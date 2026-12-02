import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-ratings-avg-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const { addFromProvider, refreshMetadata } = await import('./services/provider-items');
const { searchLocal } = await import('./search/local');
const { parseItemForm } = await import('./forms');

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
	const erin = person('Erin');
	const list = categories.createCategoryFromTemplate(owner.id, 'movies');
	saveShares(owner.id, list.id, [{ userId: erin.id, role: 'edit' }]);
	const item = items.createItem(owner.id, { categoryId: list.id, title: 'Heat' });
	return { owner, erin, list, item, statuses: list.statuses };
}

const cached = (itemId: number, userId: number) => items.getItem(userId, itemId).rating;

describe('a person’s rating is the average of their own rated logs', () => {
	it('the owner’s is kept on the item, rounded, and unrated logs are ignored', () => {
		const h = household();
		expect(cached(h.item.id, h.owner.id)).toBeNull();
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-01', rating: 100 }, h.statuses);
		expect(cached(h.item.id, h.owner.id)).toBe(100);
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-02' }, h.statuses);
		expect(cached(h.item.id, h.owner.id)).toBe(100);
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-03', rating: 10 }, h.statuses);
		// (100 + 10) / 2 = 55, shown as 5.5/10
		expect(cached(h.item.id, h.owner.id)).toBe(55);
		expect(rawDb().prepare('SELECT rating FROM items WHERE id = ?').get(h.item.id)).toEqual({ rating: 55 });
	});

	it('a member’s is kept in their own progress, and the owner’s is untouched', () => {
		const h = household();
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-01', rating: 90 }, h.statuses);
		items.addLog(h.erin.id, h.item.id, { date: '2024-02-01', rating: 30 }, h.statuses);
		items.addLog(h.erin.id, h.item.id, { date: '2024-02-02', rating: 51 }, h.statuses);
		expect(cached(h.item.id, h.owner.id)).toBe(90);
		// 40.5 rounds to 41
		expect(cached(h.item.id, h.erin.id)).toBe(41);
		expect(
			rawDb()
				.prepare('SELECT rating FROM item_progress WHERE item_id = ? AND user_id = ?')
				.get(h.item.id, h.erin.id)
		).toEqual({ rating: 41 });
		expect(rawDb().prepare('SELECT rating FROM items WHERE id = ?').get(h.item.id)).toEqual({ rating: 90 });
	});

	it('editing a log or deleting it recomputes, down to no rating at all', async () => {
		const h = household();
		const a = items.addLog(h.owner.id, h.item.id, { date: '2024-01-01', rating: 80 }, h.statuses);
		const b = items.addLog(h.owner.id, h.item.id, { date: '2024-01-02', rating: 40 }, h.statuses);
		expect(cached(h.item.id, h.owner.id)).toBe(60);
		items.updateLog(h.owner.id, b.id, { date: '2024-01-02', rating: 100 });
		expect(cached(h.item.id, h.owner.id)).toBe(90);
		// Clearing a log's rating takes it out of the average
		items.updateLog(h.owner.id, a.id, { date: '2024-01-01', rating: null });
		expect(cached(h.item.id, h.owner.id)).toBe(100);
		await items.deleteLog(h.owner.id, b.id);
		expect(cached(h.item.id, h.owner.id)).toBeNull();

		// A member who drops their only rated log goes back to no rating
		const e = items.addLog(h.erin.id, h.item.id, { date: '2024-03-01', rating: 70 }, h.statuses);
		expect(cached(h.item.id, h.erin.id)).toBe(70);
		await items.deleteLog(h.erin.id, e.id);
		expect(cached(h.item.id, h.erin.id)).toBeNull();
	});

	it('the item form no longer carries a rating or notes, even if one is sent', () => {
		const h = household();
		const form = new FormData();
		form.set('title', 'Heat');
		form.set('rating', '9');
		form.set('notes', 'sneaky');
		form.set('description', 'Shared text');
		const parsed = parseItemForm(form, h.list, []);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.data).not.toHaveProperty('rating');
		expect(parsed.data).not.toHaveProperty('notes');
		expect(parsed.data.description).toBe('Shared text');
	});

	it('the list’s sort and filter on rating use the average', () => {
		const h = household();
		const other = items.createItem(h.owner.id, { categoryId: h.list.id, title: 'Alien' });
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-01', rating: 100 }, h.statuses);
		items.addLog(h.owner.id, h.item.id, { date: '2024-01-02', rating: 10 }, h.statuses);
		items.addLog(h.owner.id, other.id, { date: '2024-01-01', rating: 60 }, h.statuses);
		const titles = (f: object) =>
			items.listItems(h.owner.id, h.list.id, h.statuses, f).rows.map((r) => r.title);
		expect(titles({ sort: 'rating' })).toEqual(['Alien', 'Heat']); // 60 beats 55
		expect(titles({ minRating: 60 })).toEqual(['Alien']);
	});
});

describe('the description is the shared text', () => {
	const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
	beforeEach(() => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL) => {
				const m = new URL(String(input)).pathname.match(/\/movie\/(\d+)$/);
				return m
					? json({
							id: Number(m[1]),
							title: `Movie ${m[1]}`,
							overview: 'From the provider',
							release_date: '2020-01-01'
						})
					: new Response('{}', { status: 404 });
			})
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	it('is filled from the provider when empty, and is searchable', async () => {
		const h = household();
		const { id } = await addFromProvider(h.owner.id, {
			provider: 'tmdb',
			kind: 'movie',
			id: '1001',
			categoryId: h.list.id,
			status: null,
			rating: null,
			logDate: null
		});
		expect(items.getItem(h.owner.id, id).description).toBe('From the provider');
		expect(searchLocal(h.owner.id, 'provider').some((x) => x.id === id)).toBe(true);
	});

	it('a hand-written one is kept when the provider is refreshed; anyone who can edit may write it', async () => {
		const h = household();
		const { id } = await addFromProvider(h.owner.id, {
			provider: 'tmdb',
			kind: 'movie',
			id: '1002',
			categoryId: h.list.id,
			status: null,
			rating: null,
			logDate: null
		});
		// An editor on the shared list writes it
		items.updateItem(h.erin.id, id, { description: 'Our own words' });
		expect(items.getItem(h.owner.id, id).description).toBe('Our own words');
		await refreshMetadata(h.owner.id, id);
		expect(items.getItem(h.owner.id, id).description).toBe('Our own words');
	});

	it('a provider’s own text is refreshed, and an empty description is filled', async () => {
		const h = household();
		const empty = items.createItem(h.owner.id, {
			categoryId: h.list.id,
			title: 'Legacy',
			provider: 'tmdb',
			providerKind: 'movie',
			providerId: '1003'
		});
		await refreshMetadata(h.owner.id, empty.id);
		expect(items.getItem(h.owner.id, empty.id).description).toBe('From the provider');

		// Text the provider wrote (recorded in its metadata) follows it
		const { id } = await addFromProvider(h.owner.id, {
			provider: 'tmdb',
			kind: 'movie',
			id: '1004',
			categoryId: h.list.id,
			status: null,
			rating: null,
			logDate: null
		});
		const meta = items.getItem(h.owner.id, id).metadata as { providerDescription?: string };
		expect(meta.providerDescription).toBe('From the provider');
		await refreshMetadata(h.owner.id, id);
		expect(items.getItem(h.owner.id, id).description).toBe('From the provider');
	});
});

describe('adding an item can log it straight away', () => {
	const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
	beforeEach(() => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL) => {
				const m = new URL(String(input)).pathname.match(/\/movie\/(\d+)$/);
				return m
					? json({ id: Number(m[1]), title: `Film ${m[1]}`, overview: 'Text' })
					: new Response('{}', { status: 404 });
			})
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	const add = (h: ReturnType<typeof household>, id: string, extra: object) =>
		addFromProvider(h.owner.id, {
			provider: 'tmdb',
			kind: 'movie',
			id,
			categoryId: h.list.id,
			status: 'planning',
			rating: null,
			logDate: null,
			...extra
		});
	const logsOf = (itemId: number) =>
		rawDb().prepare('SELECT date, rating, notes FROM item_logs WHERE item_id = ?').all(itemId) as {
			date: string;
			rating: number | null;
			notes: string | null;
		}[];

	it('a rating makes a log dated today, keeps the chosen status, and is the item’s rating', async () => {
		const h = household();
		const { id } = await add(h, '2001', { rating: 80 });
		const logs = logsOf(id);
		expect(logs).toEqual([{ date: items.localDay(Date.now()), rating: 80, notes: null }]);
		expect(items.getItem(h.owner.id, id)).toMatchObject({ status: 'planning', rating: 80 });
	});

	it('notes alone make a log too; a chosen date is used; nothing at all makes none', async () => {
		const h = household();
		const a = await add(h, '2002', { logNotes: 'Saw the trailer' });
		expect(logsOf(a.id)).toEqual([
			{ date: items.localDay(Date.now()), rating: null, notes: 'Saw the trailer' }
		]);
		expect(items.getItem(h.owner.id, a.id)).toMatchObject({ status: 'planning', rating: null });

		const b = await add(h, '2003', { rating: 60, logDate: '2023-12-25' });
		expect(logsOf(b.id)).toEqual([{ date: '2023-12-25', rating: 60, notes: null }]);

		const c = await add(h, '2004', {});
		expect(logsOf(c.id)).toEqual([]);
	});
});
