import fs from 'node:fs/promises';
import { asc, eq } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import { db, rawDb, schema } from '../../db';
import {
	absoluteUploadPath,
	copyStoredFiles,
	deleteStoredFiles,
	storeImageFromUrl,
	storeUploadedFile,
	type StoredImage
} from '../../images/store';
import type { Image } from '../../db/schema';
import { sealedFromMe } from '../sealed';
import { getItem } from './crud';
import { getOwnedLog } from './logs';

/** The photos on one log, in the order they were added */
export function listLogImages(logId: number) {
	return db()
		.select()
		.from(schema.images)
		.where(eq(schema.images.logId, logId))
		.orderBy(asc(schema.images.id))
		.all();
}

// --- Images -------------------------------------------------------------------------

export type ImageSource = { type: 'file'; file: File } | { type: 'url'; url: string; linkOnly: boolean };

/**
 * Item photos belong to the list's owner (and are stored in their folder), whoever adds them; adding
 * one needs edit access. Log photos belong to whoever wrote the log.
 */
export async function addImage(
	userId: number,
	target: { itemId: number } | { logId: number },
	source: ImageSource
): Promise<Image> {
	const ownerId =
		'itemId' in target
			? getItem(userId, target.itemId, 'edit').userId
			: getOwnedLog(userId, target.logId).userId;
	let stored: StoredImage | null = null;
	let kind: Image['kind'];
	let sourceUrl: string | null = null;

	if (source.type === 'file') {
		stored = await storeUploadedFile(ownerId, source.file);
		kind = 'upload';
	} else if (source.linkOnly) {
		const url = source.url.trim();
		if (!/^https?:\/\//i.test(url)) throw new Error('Image links must start with http:// or https://');
		kind = 'url_link';
		sourceUrl = url;
	} else {
		stored = await storeImageFromUrl(ownerId, source.url.trim());
		kind = 'url_copy';
		sourceUrl = source.url.trim();
	}

	const itemId = 'itemId' in target ? target.itemId : null;
	const logId = 'logId' in target ? target.logId : null;
	// The photo and (for an item's first one) the cover go in together
	return db().transaction(() => {
		const img = db()
			.insert(schema.images)
			.values({
				userId: ownerId,
				itemId,
				logId,
				kind,
				path: stored?.path ?? null,
				thumbPath: stored?.thumbPath ?? null,
				sourceUrl,
				width: stored?.width ?? null,
				height: stored?.height ?? null
			})
			.returning()
			.get();

		// The first item image becomes the cover automatically
		if (itemId) {
			const item = db().select().from(schema.items).where(eq(schema.items.id, itemId)).get();
			if (item && !item.coverImageId) {
				db().update(schema.items).set({ coverImageId: img.id }).where(eq(schema.items.id, itemId)).run();
			}
		}
		return img;
	});
}

/** Collects image inputs from a form: `<prefix>files` (multiple), `<prefix>url`, `<prefix>link_only`. */
export function imageSourcesFromForm(form: FormData, prefix = ''): ImageSource[] {
	const out: ImageSource[] = [];
	for (const entry of form.getAll(`${prefix}files`)) {
		if (entry instanceof File && entry.size > 0) out.push({ type: 'file', file: entry });
	}
	const url = String(form.get(`${prefix}url`) ?? '').trim();
	if (url) out.push({ type: 'url', url, linkOnly: form.get(`${prefix}link_only`) === 'on' });
	return out;
}

/** A photo the viewer may change: on an item they can edit, or on one of their own logs */
export function getEditableImage(userId: number, imageId: number) {
	const img = db().select().from(schema.images).where(eq(schema.images.id, imageId)).get();
	if (!img) error(404, 'Image not found');
	if (img.logId !== null) getOwnedLog(userId, img.logId);
	else if (img.itemId !== null) getItem(userId, img.itemId, 'edit');
	else error(404, 'Image not found');
	return img;
}

export async function deleteImage(userId: number, imageId: number) {
	const img = getEditableImage(userId, imageId);
	// The row and the cover that pointed at it change together; the files go once that has saved
	db().transaction(() => {
		db().delete(schema.images).where(eq(schema.images.id, imageId)).run();
		if (img.itemId) {
			const item = db().select().from(schema.items).where(eq(schema.items.id, img.itemId)).get();
			if (item?.coverImageId === imageId) {
				const next = db()
					.select({ id: schema.images.id })
					.from(schema.images)
					.where(eq(schema.images.itemId, img.itemId))
					.orderBy(asc(schema.images.id))
					.get();
				db()
					.update(schema.items)
					.set({ coverImageId: next?.id ?? null })
					.where(eq(schema.items.id, img.itemId))
					.run();
			}
		}
	});
	await deleteStoredFiles(img);
}

export function setCover(userId: number, itemId: number, imageId: number) {
	getItem(userId, itemId, 'edit');
	const img = getEditableImage(userId, imageId);
	if (img.itemId !== itemId) error(400, 'That image belongs to another item');
	db().update(schema.items).set({ coverImageId: imageId }).where(eq(schema.items.id, itemId)).run();
}

/** Both photos show the same picture: the same link, or stored files with the same bytes */
async function samePhoto(a: Image, b: Image) {
	if (!a.path || !b.path) return !a.path && !b.path && a.sourceUrl === b.sourceUrl;
	if (a.width !== b.width || a.height !== b.height) return false;
	try {
		const [x, y] = await Promise.all([a.path, b.path].map((p) => fs.readFile(absoluteUploadPath(p))));
		return x.equals(y);
	} catch {
		return false; // a file is missing
	}
}

/**
 * Makes a photo on anyone's log of the item its cover; only the list's owner may. The item gets its own
 * copy, so the cover stays when the log goes. A photo the item already has a copy of is used again.
 */
export async function setCoverFromLog(userId: number, itemId: number, imageId: number) {
	const item = getItem(userId, itemId);
	if (item.userId !== userId) error(403, "Only the list's owner can do that");
	const found = rawDb()
		.prepare(
			`SELECT ${sealedFromMe('l.user_id')} AS sealed
			 FROM (SELECT @user AS id) me CROSS JOIN images im
			 JOIN item_logs l ON l.id = im.log_id JOIN items i ON i.id = l.item_id
			 WHERE im.id = @image AND i.id = @item`
		)
		.get({ user: userId, image: imageId, item: itemId }) as { sealed: number } | undefined;
	if (!found || found.sealed) error(404, 'Image not found');
	const photo = db().select().from(schema.images).where(eq(schema.images.id, imageId)).get()!;

	const own = db().select().from(schema.images).where(eq(schema.images.itemId, itemId)).all();
	for (const img of own) if (await samePhoto(img, photo)) return setCover(userId, itemId, img.id);

	const { id: _id, createdAt: _createdAt, ...values } = photo;
	const files = photo.path ? await copyStoredFiles(userId, photo.path, photo.thumbPath) : null;
	try {
		db().transaction(() => {
			const copy = db()
				.insert(schema.images)
				.values({ ...values, ...files, userId, itemId, logId: null })
				.returning()
				.get();
			setCover(userId, itemId, copy.id);
		});
	} catch (e) {
		if (files) await deleteStoredFiles(files);
		throw e;
	}
}
