import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sealed-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { canSeeUpload, saveShares } = await import('./services/access');
const { compareView } = await import('./services/compare');
const { mergeItems } = await import('./services/merge');
const { searchLocal } = await import('./search/local');

const { createCategoryFromTemplate, getCategoryById, updateCategory } = categories;
const { addLog, createItem, getItemDetail, showWithoutRating, updateItem, updateLog } = items;

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

function seal(ownerId: number, listId: number, sealedScores: boolean) {
	const { category } = getCategoryById(ownerId, listId);
	updateCategory(ownerId, listId, {
		name: category.name,
		icon: category.icon,
		color: category.color,
		statuses: category.statuses,
		providerKinds: category.providerKinds,
		sealedScores
	});
}

/** Daniel's whiskey list, shared with Erin (can edit) and Vic (can view), sealed unless said otherwise */
function household(sealed = true) {
	const owner = person('Daniel');
	const erin = person('Erin');
	const vic = person('Vic');
	const list = createCategoryFromTemplate(owner.id, 'whiskey');
	saveShares(owner.id, list.id, [
		{ userId: erin.id, role: 'edit' },
		{ userId: vic.id, role: 'view' }
	]);
	if (sealed) seal(owner.id, list.id, true);
	const item = createItem(owner.id, { categoryId: list.id, title: 'Lagavulin 16', status: 'wishlist' });
	return { owner, erin, vic, list, statuses: list.statuses, item };
}
type House = ReturnType<typeof household>;

const log = (h: House, userId: number, rating: number | null, notes: string | null, itemId = h.item.id) =>
	addLog(
		userId,
		itemId,
		{ date: '2026-10-01', rating, notes, location: 'Islaybar', price: null, custom: {} },
		h.statuses
	);

const other = (viewerId: number, personId: number, itemId: number) =>
	getItemDetail(viewerId, itemId).members.find((m) => m.userId === personId)!;

describe('sealed scores', () => {
	it('is off by default, and off changes nothing', () => {
		const h = household(false);
		expect(getCategoryById(h.owner.id, h.list.id).category.sealedScores).toBe(false);
		log(h, h.erin.id, 80, 'kippers');
		const erin = other(h.owner.id, h.erin.id, h.item.id);
		expect(erin).toMatchObject({ rating: 80, sealed: false, rated: true });
		expect(erin.logs[0]).toMatchObject({ rating: 80, notes: 'kippers', sealed: false });
		expect(searchLocal(h.owner.id, 'kippers')).toHaveLength(1);
	});

	it('masks the owner and members from each other, with none of the text in the data', () => {
		const h = household();
		log(h, h.owner.id, 90, 'bonfire');
		log(h, h.erin.id, 40, 'kippers');
		updateItem(h.erin.id, h.item.id, { favorite: true });
		for (const [viewer, hidden] of [
			[h.vic.id, ['bonfire', 'kippers']],
			[h.erin.id, []]
		] as const) {
			const detail = getItemDetail(viewer, h.item.id);
			for (const text of hidden) expect(JSON.stringify(detail)).not.toContain(text);
		}
		const erin = other(h.vic.id, h.erin.id, h.item.id);
		expect(erin).toMatchObject({
			sealed: true,
			rated: true,
			status: null,
			rating: null,
			favorite: false,
			tracked: true,
			logCount: 1
		});
		expect(erin.logs[0]).toMatchObject({
			sealed: true,
			rating: null,
			notes: null,
			custom: {},
			date: '2026-10-01',
			location: 'Islaybar'
		});
		expect(other(h.vic.id, h.owner.id, h.item.id).sealed).toBe(true);
		// Both rated it: open to each other
		expect(other(h.owner.id, h.erin.id, h.item.id).logs[0].notes).toBe('kippers');
		expect(other(h.erin.id, h.owner.id, h.item.id).rating).toBe(90);
	});

	it('seals notes and custom fields without a rating, and leaves a bare log open', () => {
		const h = household();
		log(h, h.erin.id, null, 'kippers');
		expect(other(h.vic.id, h.erin.id, h.item.id)).toMatchObject({ sealed: true, rated: false });
		const g = household();
		log(g, g.erin.id, null, null);
		expect(other(g.vic.id, g.erin.id, g.item.id)).toMatchObject({ sealed: false });
		rawDb().prepare(`UPDATE item_logs SET custom = '{"nose":"tar"}' WHERE item_id = ?`).run(g.item.id);
		const erin = other(g.vic.id, g.erin.id, g.item.id);
		expect(erin.sealed).toBe(true);
		expect(erin.logs[0].custom).toEqual({});
	});

	it('leaves someone with only a planned status visible', () => {
		const h = household();
		expect(other(h.erin.id, h.owner.id, h.item.id)).toMatchObject({ sealed: false, status: 'wishlist' });
	});

	it('opens on rating, seals again without it, and opens when turned off', () => {
		const h = household();
		log(h, h.erin.id, 40, 'kippers');
		const mine = log(h, h.vic.id, 70, null);
		expect(other(h.vic.id, h.erin.id, h.item.id)).toMatchObject({ sealed: false, rating: 40 });
		updateLog(h.vic.id, mine.id, { ...mine, rating: null });
		expect(other(h.vic.id, h.erin.id, h.item.id).sealed).toBe(true);
		seal(h.owner.id, h.list.id, false);
		expect(other(h.vic.id, h.erin.id, h.item.id)).toMatchObject({ sealed: false, rating: 40 });
	});

	it('"Show without rating" is for one viewer and one item, and needs access', () => {
		const h = household();
		const second = createItem(h.owner.id, { categoryId: h.list.id, title: 'Ardbeg' });
		log(h, h.erin.id, 40, 'kippers');
		log(h, h.erin.id, 60, 'smoke', second.id);
		showWithoutRating(h.vic.id, h.item.id);
		showWithoutRating(h.vic.id, h.item.id);
		expect(other(h.vic.id, h.erin.id, h.item.id).rating).toBe(40);
		expect(other(h.vic.id, h.erin.id, second.id).sealed).toBe(true);
		expect(other(h.owner.id, h.erin.id, h.item.id).sealed).toBe(true);
		const outsider = person('Otto');
		expect(() => showWithoutRating(outsider.id, h.item.id)).toThrow();
		expect(
			rawDb().prepare('SELECT COUNT(*) AS n FROM item_unseals WHERE user_id = ?').get(outsider.id)
		).toEqual({ n: 0 });
	});

	it('only the owner can change the setting', () => {
		const h = household();
		expect(() => seal(h.erin.id, h.list.id, false)).toThrow();
		expect(getCategoryById(h.owner.id, h.list.id).category.sealedScores).toBe(true);
	});

	it('keeps Compare from using or giving away sealed ratings', () => {
		const h = household();
		const a = createItem(h.owner.id, { categoryId: h.list.id, title: 'Aberlour' });
		const z = createItem(h.owner.id, { categoryId: h.list.id, title: 'Zuidam' });
		log(h, h.erin.id, 20, null, a.id);
		log(h, h.erin.id, 100, null, z.id);
		log(h, h.owner.id, 80, null, z.id);
		const view = (sort?: string, show?: string) =>
			compareView(h.vic.id, h.list.id, h.statuses, { sort, show })!;
		const col = view().people.findIndex((p) => p.id === h.erin.id);
		const sorted = view(`person:${h.erin.id}`);
		expect(sorted.items.map((i) => i.title)).toEqual(['Aberlour', 'Lagavulin 16', 'Zuidam']);
		expect(sorted.items[2].entries[col]).toEqual({ status: null, rating: null, sealed: true, rated: true });
		expect(view('gap').items.map((i) => i.title)).toEqual(['Aberlour', 'Lagavulin 16', 'Zuidam']);
		expect(sorted.counts).toMatchObject({ theirs: 2, disagree: 0, want: 0 });
		expect(sorted.summary.averages[col]).toMatchObject({ average: null, rated: 0, sealed: 2 });
		const pair = sorted.summary.pairs.find((p) => p.a.id === h.owner.id && p.b.id === h.erin.id)!;
		expect(pair).toMatchObject({ shared: 0, percent: null, sealed: true });
		// Erin rated Zuidam and so did the owner: open between those two
		const erins = compareView(h.erin.id, h.list.id, h.statuses, { show: 'disagree' })!;
		expect(erins.items).toEqual([]);
		expect(erins.summary.pairs.find((p) => p.a.id === h.erin.id && p.b.id === h.owner.id)?.shared).toBe(1);
	});

	it('does not find an item by sealed notes, but does by what stays visible', () => {
		const h = household();
		log(h, h.erin.id, 40, 'kippers');
		log(h, h.vic.id, null, 'seaweed');
		const found = (q: string) => searchLocal(h.vic.id, q).map((x) => x.id);
		expect(found('kippers')).toEqual([]);
		expect(found('lagavulin kippers')).toEqual([]);
		for (const q of ['lagavulin', 'islaybar', 'seaweed']) expect(found(q)).toEqual([h.item.id]);
		expect(searchLocal(h.erin.id, 'kippers')).toHaveLength(1);
		showWithoutRating(h.vic.id, h.item.id);
		expect(found('kippers')).toEqual([h.item.id]);
	});

	it('refuses a sealed log photo, but not an item photo', () => {
		const h = household();
		const theirs = log(h, h.erin.id, null, null);
		const photo = (values: { itemId?: number; logId?: number }, path: string) =>
			db()
				.insert(schema.images)
				.values({ userId: h.erin.id, kind: 'upload', path, ...values })
				.run();
		const onLog = `u${h.erin.id}/log-${h.item.id}.webp`;
		const onItem = `u${h.owner.id}/item-${h.item.id}.webp`;
		photo({ logId: theirs.id }, onLog);
		photo({ itemId: h.item.id }, onItem);
		expect(canSeeUpload(h.vic.id, onLog)).toBe(false);
		expect(canSeeUpload(h.owner.id, onLog)).toBe(false);
		expect(canSeeUpload(h.erin.id, onLog)).toBe(true);
		expect(canSeeUpload(h.vic.id, onItem)).toBe(true);
		showWithoutRating(h.vic.id, h.item.id);
		expect(canSeeUpload(h.vic.id, onLog)).toBe(true);
	});

	it('carries "Show without rating" over in a merge', () => {
		const h = household();
		const dupe = createItem(h.owner.id, { categoryId: h.list.id, title: 'Lagavulin 16' });
		log(h, h.erin.id, 40, 'kippers', dupe.id);
		showWithoutRating(h.vic.id, dupe.id);
		showWithoutRating(h.owner.id, dupe.id);
		showWithoutRating(h.owner.id, h.item.id);
		mergeItems(h.owner.id, h.item.id, dupe.id);
		expect(other(h.vic.id, h.erin.id, h.item.id)).toMatchObject({ sealed: false, rating: 40 });
		expect(other(h.owner.id, h.erin.id, h.item.id).sealed).toBe(false);
	});
});
