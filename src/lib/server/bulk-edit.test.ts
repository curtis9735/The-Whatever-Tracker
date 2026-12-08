import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-bulk-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const bulk = await import('./services/bulk');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

/** Daniel's whiskey list, shared with Erin (edit) and Vic (view); four items, two of them tagged */
function setup() {
	const owner = person('Daniel');
	const editor = person('Erin');
	const viewer = person('Vic');
	const list = categories.createCategoryFromTemplate(owner.id, 'whiskey');
	saveShares(owner.id, list.id, [
		{ userId: editor.id, role: 'edit' },
		{ userId: viewer.id, role: 'view' }
	]);
	const make = (title: string, tags: string[] = [], status = 'wishlist') =>
		items.createItem(owner.id, { categoryId: list.id, title, status }, tags);
	const a = make('Ardbeg 10', ['peated']);
	const b = make('Bowmore 12', ['peated', 'islay']);
	const c = make('Glenfiddich 12');
	const d = make('Laphroaig 10', [], 'open');
	return { owner, editor, viewer, list, a, b, c, d, ids: [a.id, b.id, c.id, d.id] };
}

const ownerOf = (id: number) =>
	(rawDb().prepare('SELECT user_id AS u FROM items WHERE id = ?').get(id) as { u: number }).u;
const ownStatus = (id: number) => items.getItem(ownerOf(id), id).status;
const statusFor = (userId: number, id: number) => items.getItem(userId, id).status;
const tagsOf = (id: number) => items.getItemTags(id).sort();
const exists = (id: number) => !!rawDb().prepare('SELECT 1 FROM items WHERE id = ?').get(id);

describe('bulk edit', () => {
	it('sets the owner status on every picked item', () => {
		const h = setup();
		const r = bulk.bulkStatus(h.owner.id, h.list.id, h.ids.slice(0, 3), 'sealed');
		expect(r.count).toBe(3);
		expect(h.ids.slice(0, 3).map((id) => ownStatus(id))).toEqual(['sealed', 'sealed', 'sealed']);
		expect(ownStatus(h.d.id)).toBe('open');
	});

	it("a shared viewer changes only their own status, not the owner's", () => {
		const h = setup();
		const r = bulk.bulkStatus(h.viewer.id, h.list.id, [h.a.id, h.b.id], 'tasted');
		expect(r.count).toBe(2);
		expect(statusFor(h.viewer.id, h.a.id)).toBe('tasted');
		expect(statusFor(h.owner.id, h.a.id)).toBe('wishlist');
		expect(statusFor(h.viewer.id, h.c.id)).toBeNull();
	});

	it('rejects a status the list does not have', () => {
		const h = setup();
		expect(bulk.bulkStatus(h.owner.id, h.list.id, [h.a.id], 'nope')).toEqual({ count: 0, unknown: true });
		expect(ownStatus(h.a.id)).toBe('wishlist');
	});

	it('adds and removes tags', () => {
		const h = setup();
		bulk.bulkTags(h.owner.id, h.list.id, [h.a.id, h.c.id], { add: 'gift, Smoky' });
		expect(tagsOf(h.a.id)).toEqual(['Smoky', 'gift', 'peated']);
		expect(tagsOf(h.c.id)).toEqual(['Smoky', 'gift']);
		const r = bulk.bulkTags(h.editor.id, h.list.id, h.ids, { remove: 'peated' });
		expect(r.count).toBe(2);
		expect(items.getItemTags(h.b.id)).toEqual(['islay']);
		expect(items.getItemTags(h.a.id)).not.toContain('peated');
	});

	it('tagging needs edit access', () => {
		const h = setup();
		expect(() => bulk.bulkTags(h.viewer.id, h.list.id, [h.a.id], { add: 'x' })).toThrow();
		expect(items.getItemTags(h.a.id)).toEqual(['peated']);
	});

	it('deleting needs edit access: a viewer deletes nothing', async () => {
		const h = setup();
		await expect(bulk.bulkDelete(h.viewer.id, h.list.id, h.ids)).rejects.toMatchObject({ status: 403 });
		expect(h.ids.every(exists)).toBe(true);
		const r = await bulk.bulkDelete(h.owner.id, h.list.id, [h.a.id, h.b.id]);
		expect(r.count).toBe(2);
		expect(exists(h.a.id)).toBe(false);
		expect(exists(h.c.id)).toBe(true);
	});

	it('a failure part-way through deletes nothing', async () => {
		const h = setup();
		rawDb().exec(
			`CREATE TRIGGER fail_delete BEFORE DELETE ON items WHEN old.id = ${h.b.id} BEGIN SELECT RAISE(ABORT, 'boom'); END`
		);
		try {
			await expect(bulk.bulkDelete(h.owner.id, h.list.id, [h.a.id, h.b.id])).rejects.toThrow('boom');
			expect(exists(h.a.id)).toBe(true);
			expect(exists(h.b.id)).toBe(true);
		} finally {
			rawDb().exec('DROP TRIGGER fail_delete');
		}
	});

	it('an editor skips items others have tracked', async () => {
		const h = setup();
		// The owner has a status on every item, so the editor may not delete them
		const r = await bulk.bulkDelete(h.editor.id, h.list.id, [h.a.id]);
		expect(r).toEqual({ count: 0, skipped: 1 });
		expect(exists(h.a.id)).toBe(true);
	});

	it('ignores ids that are on another list', () => {
		const h = setup();
		const other = categories.createCategoryFromTemplate(h.owner.id, 'tv-shows');
		const stray = items.createItem(h.owner.id, { categoryId: other.id, title: 'Dune', status: null });
		const ids = bulk.bulkTargetIds(h.owner.id, h.list.id, { ids: [h.a.id, stray.id, 999999] });
		expect(ids).toEqual([h.a.id]);
	});

	it('"all" with a filter only picks matching items, across pages', () => {
		const h = setup();
		const filters = bulk.filtersFromParams(new URLSearchParams('tag=peated&page=2'), []);
		expect(bulk.bulkTargetIds(h.owner.id, h.list.id, { all: true, filters }).sort()).toEqual(
			[h.a.id, h.b.id].sort()
		);
		const byStatus = bulk.filtersFromParams(new URLSearchParams('status=open'), []);
		const ids = bulk.bulkTargetIds(h.owner.id, h.list.id, { all: true, filters: byStatus });
		expect(ids).toEqual([h.d.id]);
		bulk.bulkStatus(h.owner.id, h.list.id, ids, 'finished');
		expect(ownStatus(h.d.id)).toBe('finished');
		expect(ownStatus(h.c.id)).toBe('wishlist');
	});

	it('"all" for a viewer matches their own status, not the owner’s', () => {
		const h = setup();
		bulk.bulkStatus(h.viewer.id, h.list.id, [h.a.id], 'tasted');
		const filters = bulk.filtersFromParams(new URLSearchParams('status=wishlist'), []);
		expect(bulk.bulkTargetIds(h.viewer.id, h.list.id, { all: true, filters })).toEqual([]);
	});
});
