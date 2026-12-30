import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-log-cover-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { cfg } = await import('./config');
const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { saveShares } = await import('./services/access');
const items = await import('./services/items');

let n = 0;
const person = (name: string) =>
	db()
		.insert(schema.users)
		.values({ username: `${name}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();

const picture = async (color: string) =>
	new File(
		[
			new Uint8Array(
				await sharp({ create: { width: 30, height: 40, channels: 3, background: color } })
					.png()
					.toBuffer()
			)
		],
		'a.png'
	);

/** The owner's list, shared with someone who can edit it and has a photo on their log */
async function setup() {
	const owner = person('Daniel');
	const erin = person('Erin');
	const list = createCategoryFromTemplate(owner.id, 'whiskey');
	saveShares(owner.id, list.id, [{ userId: erin.id, role: 'edit' }]);
	const item = items.createItem(owner.id, { categoryId: list.id, title: 'The Whistler' });
	const log = items.addLog(erin.id, item.id, { date: '2026-12-23', notes: 'A delight' }, list.statuses);
	const photo = await items.addImage(
		erin.id,
		{ logId: log.id },
		{ type: 'file', file: await picture('red') }
	);
	return { owner, erin, list, item, log, photo };
}

const file = (rel: string | null) => path.join(cfg().uploadsDir, rel!);
const seal = (listId: number) =>
	rawDb().prepare('UPDATE categories SET sealed_scores = 1 WHERE id = ?').run(listId);
const photosSeenBy = (userId: number, itemId: number, of: number) =>
	items.getItemDetail(userId, itemId).members.find((m) => m.userId === of)!.logs[0].images;

describe('a log photo as the cover', () => {
	it("copies someone else's photo to the item, and the copy outlives the log", async () => {
		const h = await setup();
		await items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id);
		const { cover, images } = items.getItemDetail(h.owner.id, h.item.id);
		expect(images).toHaveLength(1);
		expect(cover).toMatchObject({
			userId: h.owner.id,
			itemId: h.item.id,
			logId: null,
			width: 30,
			height: 40
		});
		expect(cover!.path).toMatch(new RegExp(`^u${h.owner.id}/`));
		expect(cover!.path).not.toBe(h.photo.path);

		await items.deleteLog(h.erin.id, h.log.id);
		expect(fs.existsSync(file(h.photo.path))).toBe(false);
		expect(fs.existsSync(file(cover!.path))).toBe(true);
		expect(fs.existsSync(file(cover!.thumbPath))).toBe(true);
		expect(items.getItemDetail(h.owner.id, h.item.id).cover?.id).toBe(cover!.id);
	});

	it('uses the copy it has when the same photo is picked again', async () => {
		const h = await setup();
		await items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id);
		const first = items.getItemDetail(h.owner.id, h.item.id).cover!;
		const blue = await items.addImage(
			h.owner.id,
			{ itemId: h.item.id },
			{ type: 'file', file: await picture('blue') }
		);
		items.setCover(h.owner.id, h.item.id, blue.id);
		await items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id);
		const { cover, images } = items.getItemDetail(h.owner.id, h.item.id);
		expect(cover!.id).toBe(first.id);
		expect(images).toHaveLength(2);
	});

	it('works for a linked photo, once', async () => {
		const h = await setup();
		const url = 'https://example.com/bottle.jpg';
		const link = await items.addImage(h.erin.id, { logId: h.log.id }, { type: 'url', url, linkOnly: true });
		await items.setCoverFromLog(h.owner.id, h.item.id, link.id);
		await items.setCoverFromLog(h.owner.id, h.item.id, link.id);
		const { cover, images } = items.getItemDetail(h.owner.id, h.item.id);
		expect(cover).toMatchObject({ kind: 'url_link', sourceUrl: url, path: null });
		expect(images).toHaveLength(1);
	});

	it("is the owner's alone, and only for photos on this item's logs", async () => {
		const h = await setup();
		const other = await setup();
		await expect(items.setCoverFromLog(h.erin.id, h.item.id, h.photo.id)).rejects.toMatchObject({
			status: 403
		});
		await expect(items.setCoverFromLog(other.owner.id, h.item.id, h.photo.id)).rejects.toMatchObject({
			status: 404
		});
		await expect(items.setCoverFromLog(h.owner.id, h.item.id, other.photo.id)).rejects.toMatchObject({
			status: 404
		});
		expect(items.getItemDetail(h.owner.id, h.item.id).cover).toBeNull();
	});

	it('leaves nothing behind when the photo’s file is missing', async () => {
		const h = await setup();
		fs.rmSync(file(h.photo.path));
		await expect(items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id)).rejects.toThrow(
			'could not be copied'
		);
		expect(db().select().from(schema.images).where(eq(schema.images.itemId, h.item.id)).all()).toEqual([]);
	});
});

describe("other people's log photos", () => {
	it('show on the item page, but not while they are sealed', async () => {
		const h = await setup();
		expect(photosSeenBy(h.owner.id, h.item.id, h.erin.id)).toEqual([
			{ id: h.photo.id, kind: 'upload', path: h.photo.path, thumbPath: h.photo.thumbPath, sourceUrl: null }
		]);
		seal(h.list.id);
		expect(photosSeenBy(h.owner.id, h.item.id, h.erin.id)).toEqual([]);
		await expect(items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id)).rejects.toMatchObject({
			status: 404
		});

		items.addLog(h.owner.id, h.item.id, { date: '2026-12-23', rating: 90 }, h.list.statuses);
		expect(photosSeenBy(h.owner.id, h.item.id, h.erin.id)).toHaveLength(1);
		await items.setCoverFromLog(h.owner.id, h.item.id, h.photo.id);
		expect(items.getItemDetail(h.owner.id, h.item.id).cover).not.toBeNull();
	});
});
