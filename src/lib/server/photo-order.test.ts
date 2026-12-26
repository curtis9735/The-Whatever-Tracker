import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-photo-order-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { addImage, createItem, deleteImage, getItemDetail, setCover } = await import('./services/items');
const links = await import('./services/share-links');

const owner = db()
	.insert(schema.users)
	.values({ username: 'owner', displayName: 'Owner', passwordHash: 'x' })
	.returning()
	.get();
const list = createCategoryFromTemplate(owner.id, 'whiskey');

describe('photo order', () => {
	it('is the order added, whatever sort_order an older photo was saved with', async () => {
		const item = createItem(owner.id, { categoryId: list.id, title: 'Ardbeg' });
		const add = (sortOrder: number) =>
			db()
				.insert(schema.images)
				.values({
					userId: owner.id,
					itemId: item.id,
					kind: 'url_link',
					sourceUrl: `https://example.com/${sortOrder}.jpg`,
					sortOrder
				})
				.returning()
				.get();
		// The old clock-based numbers wrapped around, so later photos could have smaller ones
		const first = add(900_000_000);
		const second = add(500_000_000);
		const third = await addImage(
			owner.id,
			{ itemId: item.id },
			{ type: 'url', url: 'https://example.com/new.jpg', linkOnly: true }
		);
		expect(third.sortOrder).toBe(0);
		const order = () => getItemDetail(owner.id, item.id).images.map((i) => i.id);
		expect(order()).toEqual([first.id, second.id, third.id]);

		// Shared pages: the list's fallback cover, then the item's gallery
		const { token } = links.createShareLink(owner.id, list.id);
		db().update(schema.items).set({ coverImageId: null }).run();
		expect(links.viewSharedList(token).items[0].cover).toBe(first.sourceUrl);
		expect(links.viewSharedItem(token, item.id).images.map((i) => i.full)).toEqual(
			[first, second, third].map((i) => i.sourceUrl)
		);

		// Deleting the cover picks the oldest photo left
		setCover(owner.id, item.id, third.id);
		await deleteImage(owner.id, third.id);
		expect(getItemDetail(owner.id, item.id).item.coverImageId).toBe(first.id);
	});
});
