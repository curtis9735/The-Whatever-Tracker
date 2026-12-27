import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-users-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const users = await import('./services/users');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const { searchLocal } = await import('./search/local');
const { db, schema } = await import('./db');

let n = 0;
const make = (isAdmin = false) => {
	const u = users.createUser({
		username: `person${++n}`,
		displayName: `Person ${n}`,
		passwordHash: 'x',
		isAdmin
	});
	return u!;
};

describe('users service', () => {
	it('creates an account and refuses a taken username', () => {
		const a = make();
		expect(a.isAdmin).toBe(false);
		expect(users.getUserById(a.id)?.username).toBe(a.username);
		expect(users.findUserByUsername(a.username)?.id).toBe(a.id);
		expect(users.createUser({ username: a.username, displayName: 'Dupe', passwordHash: 'y' })).toBeNull();
		expect(users.findUserByUsername('nobody')).toBeNull();
	});

	it('gives and takes away admin rights', () => {
		const first = make(true);
		const other = make();
		expect(users.setAdmin(other.id, true)).toEqual({ ok: true });
		expect(users.getUserById(other.id)?.isAdmin).toBe(true);
		expect(users.setAdmin(other.id, false)).toEqual({ ok: true });
		expect(users.getUserById(other.id)?.isAdmin).toBe(false);
		expect(users.setAdmin(999999, true)).toEqual({ ok: false, reason: 'not-found' });
		expect(first.isAdmin).toBe(true);
	});

	it('never demotes or deletes the last admin', async () => {
		// Other tests may have made admins in this database: clear them down to one
		for (const u of users.listUsers().filter((x) => x.isAdmin))
			db().delete(schema.users).where(eq(schema.users.id, u.id)).run();
		const only = make(true);
		expect(users.adminCount()).toBe(1);
		expect(users.setAdmin(only.id, false)).toEqual({ ok: false, reason: 'last-admin' });
		expect(await users.deleteUser(only.id)).toEqual({ ok: false, reason: 'last-admin' });
		expect(users.getUserById(only.id)?.isAdmin).toBe(true);
		// A second admin makes the first one removable again
		const second = make(true);
		expect(users.setAdmin(only.id, false)).toEqual({ ok: true });
		expect(users.setAdmin(second.id, false)).toEqual({ ok: false, reason: 'last-admin' });
	});

	it('updates the name, password hash and onboarded flag', () => {
		const u = make();
		users.setDisplayName(u.id, 'New Name');
		users.setPasswordHash(u.id, 'newhash');
		users.markOnboarded(u.id);
		const got = users.getUserById(u.id)!;
		expect(got.displayName).toBe('New Name');
		expect(got.passwordHash).toBe('newhash');
		expect(got.onboarded).toBe(true);
	});

	it('lists people with their item and shared-list counts', () => {
		const u = make();
		categories.createCategoryFromTemplate(u.id, 'whiskey');
		const row = users.listUsers().find((x) => x.id === u.id)!;
		expect(row.items).toBe(0);
		expect(row.sharedLists).toBe(0);
	});

	it('deletes an account and what it owns', async () => {
		const u = make();
		categories.createCategoryFromTemplate(u.id, 'whiskey');
		expect(await users.deleteUser(u.id)).toEqual({ ok: true, username: u.username });
		expect(users.getUserById(u.id)).toBeNull();
		expect(categories.listCategories(u.id)).toHaveLength(0);
		expect(await users.deleteUser(u.id)).toEqual({ ok: false, reason: 'not-found' });
	});

	it("takes a deleted person's notes out of the search of other people's items", async () => {
		const owner = make();
		const writer = make();
		const note = (listId: number, title: string, text: string) => {
			const list = categories.getCategoryById(owner.id, listId).category;
			const item = items.createItem(owner.id, { categoryId: list.id, title, status: 'wishlist' });
			items.addLog(
				writer.id,
				item.id,
				{ date: '2026-10-01', rating: null, notes: text, location: null, price: null, custom: {} },
				list.statuses
			);
		};
		const open = categories.createCategoryFromTemplate(owner.id, 'whiskey');
		const sealed = categories.createCategoryFromTemplate(owner.id, 'movies');
		for (const list of [open, sealed]) saveShares(owner.id, list.id, [{ userId: writer.id, role: 'edit' }]);
		categories.updateCategory(owner.id, sealed.id, {
			name: sealed.name,
			icon: sealed.icon,
			color: sealed.color,
			statuses: sealed.statuses,
			providerKinds: sealed.providerKinds,
			sealedScores: true
		});
		note(open.id, 'Lagavulin', 'zanzibar');
		note(sealed.id, 'Clue', 'xylophone');
		expect(searchLocal(owner.id, 'zanzibar')).toHaveLength(1);
		expect(searchLocal(owner.id, 'xylophone')).toEqual([]);

		await users.deleteUser(writer.id);
		expect(searchLocal(owner.id, 'zanzibar')).toEqual([]);
		expect(searchLocal(owner.id, 'xylophone')).toEqual([]);
		// The items themselves are still found
		expect(searchLocal(owner.id, 'Lagavulin')).toHaveLength(1);
		expect(searchLocal(owner.id, 'Clue')).toHaveLength(1);
	});
});
