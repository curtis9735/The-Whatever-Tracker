import { and, eq, sql } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import { db, rawDb, schema } from '../../db';
import { reindexItem } from '../../search/local';
import { deleteStoredFiles } from '../../images/store';
import { getCategoryById } from '../categories';
import { listAccess, requireAccess } from '../access';
import type { Item } from '../../db/schema';
import type { ListAccess, StatusDef } from '$lib/types';
import { ownersProgressFields, PROGRESS_KEYS } from '$lib/episodes';
import { PERSONAL, type ItemInput, type Progress, type ViewItem } from './types';
import { writeTags } from './tags';

/**
 * The item, if its list is the viewer's or shared with them. `need`: 'view' for reading and for the
 * viewer's own progress (status, rating, logs…), 'edit' to change the item itself.
 */
export function getItem(userId: number, itemId: number, need: ListAccess = 'view'): ViewItem {
	const item = db().select().from(schema.items).where(eq(schema.items.id, itemId)).get();
	const access = item ? listAccess(userId, item.categoryId) : null;
	requireAccess(access, need, 'Item not found');
	if (item!.userId === userId) return { ...item!, access: access! };
	const p = db()
		.select()
		.from(schema.itemProgress)
		.where(and(eq(schema.itemProgress.itemId, itemId), eq(schema.itemProgress.userId, userId)))
		.get();
	return {
		...item!,
		status: p?.status ?? null,
		rating: p?.rating ?? null,
		favorite: p?.favorite ?? false,
		notes: p?.notes ?? null,
		lastLoggedAt: p?.lastLoggedAt ?? null,
		access: access!
	};
}

/** Saves the viewer's own status or favorite, and marks the item as just changed for them */
export function setProgress(userId: number, item: Pick<Item, 'id' | 'userId'>, patch: Progress) {
	const updatedAt = new Date();
	if (item.userId === userId) {
		db()
			.update(schema.items)
			.set({ ...patch, updatedAt })
			.where(eq(schema.items.id, item.id))
			.run();
		return;
	}
	db()
		.insert(schema.itemProgress)
		.values({ itemId: item.id, userId, ...patch, updatedAt })
		.onConflictDoUpdate({
			target: [schema.itemProgress.itemId, schema.itemProgress.userId],
			set: { ...patch, updatedAt }
		})
		.run();
}

function splitPatch(patch: Partial<ItemInput>) {
	const personal: Progress = {};
	const shared: Partial<ItemInput> = {};
	for (const [k, v] of Object.entries(patch)) {
		if (v === undefined) continue;
		if ((PERSONAL as readonly string[]).includes(k)) (personal as Record<string, unknown>)[k] = v;
		else (shared as Record<string, unknown>)[k] = v;
	}
	return { personal, shared };
}

/** Whether a submitted value is what the item already has (an empty text counts as no value) */
function sameValue(a: unknown, b: unknown) {
	const plain = (v: unknown): string =>
		JSON.stringify(v === '' || v === undefined ? null : v, (_k, x) =>
			x && typeof x === 'object' && !Array.isArray(x)
				? Object.fromEntries(Object.entries(x).sort(([m], [n]) => (m < n ? -1 : m > n ? 1 : 0)))
				: x
		);
	return plain(a) === plain(b);
}

/**
 * A show's saved "Current season / episode" is its owner's progress (they become the owner's watched
 * episodes once the show is linked to TMDB), so only the owner sets them: anyone else's values are
 * dropped and the owner's kept.
 */
function keepOwnersProgress(custom: Record<string, unknown>, current: Record<string, unknown> = {}) {
	const out = { ...custom };
	for (const k of PROGRESS_KEYS) {
		if (k in current) out[k] = current[k];
		else delete out[k];
	}
	return out;
}

/**
 * A status in another list: the same one if it has it, otherwise its first status in the same group
 * (Watching → Playing), or its first status.
 */
export function statusInList(key: string | null, from: StatusDef[], to: StatusDef[]) {
	if (!key || to.some((s) => s.key === key)) return key;
	const group = from.find((s) => s.key === key)?.group;
	return to.find((s) => s.group === group)?.key ?? to[0]?.key ?? null;
}

/**
 * After an item moves to a list with other statuses, everyone's status the new list doesn't have
 * becomes its closest one (statusInList). `skipUserId` is the mover when they picked their own status.
 */
function remapStatuses(
	item: Pick<Item, 'id' | 'userId'>,
	from: StatusDef[],
	to: StatusDef[],
	skipUserId: number | null
) {
	const keys = new Set(to.map((s) => s.key));
	const remap = (key: string) => statusInList(key, from, to);
	const sqlite = rawDb();
	if (skipUserId !== item.userId) {
		const own = sqlite.prepare('SELECT status FROM items WHERE id = ?').get(item.id) as {
			status: string | null;
		};
		if (own.status && !keys.has(own.status)) {
			sqlite.prepare('UPDATE items SET status = ? WHERE id = ?').run(remap(own.status), item.id);
		}
	}
	const rows = sqlite
		.prepare('SELECT user_id AS userId, status FROM item_progress WHERE item_id = ? AND status IS NOT NULL')
		.all(item.id) as { userId: number; status: string }[];
	const set = sqlite.prepare('UPDATE item_progress SET status = ? WHERE item_id = ? AND user_id = ?');
	for (const r of rows) {
		if (r.userId !== skipUserId && !keys.has(r.status)) set.run(remap(r.status), item.id, r.userId);
	}
}

export function createItem(userId: number, input: ItemInput, tagNames: string[] = []): ViewItem {
	// 404 if the list isn't the viewer's, 403 if it's shared with them only to view
	const { category } = getCategoryById(userId, input.categoryId, 'edit');
	// Items belong to the list's owner; someone else adding one keeps their own status
	const ownerId = category.userId;
	const theirs = ownerId === userId;
	const now = new Date();
	// The item, the creator's own status and the tags are saved together or not at all
	const item = db().transaction(() => {
		const row = db()
			.insert(schema.items)
			.values({
				userId: ownerId,
				categoryId: input.categoryId,
				title: input.title,
				subtitle: input.subtitle || null,
				description: input.description || null,
				status: theirs ? input.status || null : null,
				favorite: theirs ? (input.favorite ?? false) : false,
				barcode: input.barcode || null,
				custom:
					theirs || !ownersProgressFields(input, category.providerKinds)
						? (input.custom ?? {})
						: keepOwnersProgress(input.custom ?? {}),
				provider: input.provider || null,
				providerKind: input.providerKind || null,
				providerId: input.providerId || null,
				externalUrl: input.externalUrl || null,
				metadata: input.metadata ?? null,
				createdAt: now,
				updatedAt: now
			})
			.returning()
			.get();
		if (!theirs) {
			setProgress(userId, row, {
				status: input.status || null,
				favorite: input.favorite ?? false
			});
		}
		writeTags(ownerId, row.id, tagNames);
		return row;
	});
	reindexItem(item.id);
	return getItem(userId, item.id);
}

/**
 * Status and favorite are the viewer's own (anyone the list is shared with can change theirs); anything else, tags included, changes the item for everyone and needs edit access.
 */
export function updateItem(userId: number, itemId: number, patch: Partial<ItemInput>, tagNames?: string[]) {
	const item = getItem(userId, itemId);
	const { personal, shared } = splitPatch(patch);
	if (Object.keys(shared).length || tagNames) requireAccess(item.access, 'edit', 'Item not found');
	const current = getCategoryById(userId, item.categoryId).category;
	let move: { from: StatusDef[]; to: StatusDef[] } | null = null;
	let listKinds = current.providerKinds;
	if (shared.categoryId !== undefined && shared.categoryId !== item.categoryId) {
		const target = getCategoryById(userId, shared.categoryId, 'edit').category;
		listKinds = [...listKinds, ...target.providerKinds];
		// Everyone's progress stays with the item, so it only moves between one owner's lists
		if (target.userId !== item.userId) error(400, 'An item can only move to another list of the same owner.');
		// …and the people it's shared with might not have the other list, so only its owner moves what they've tracked
		if (item.userId !== userId && othersTracked(item.id, userId)) {
			error(403, 'Others have tracked this, so only the list’s owner can move it to another list.');
		}
		move = { from: current.statuses, to: target.statuses };
		// A status the new list doesn't have (the form's status menu went blank) isn't a choice: it's remapped below
		if (personal.status !== undefined && !target.statuses.some((s) => s.key === personal.status)) {
			delete personal.status;
		}
	}
	if (item.userId !== userId) {
		if (shared.custom && ownersProgressFields({ ...item, ...shared }, listKinds)) {
			shared.custom = keepOwnersProgress(shared.custom, item.custom);
		}
		// The edit form sends every field: only real changes count as an edit (and move the owner's "recent")
		for (const k of Object.keys(shared) as (keyof typeof shared)[]) {
			if (sameValue(shared[k], item[k as keyof Item])) delete shared[k];
		}
	}
	// The edit, the viewer's own progress, the status remap and the tags are saved together or not at all
	db().transaction(() => {
		if (item.userId === userId) {
			db()
				.update(schema.items)
				.set({ ...shared, ...personal, updatedAt: new Date() })
				.where(eq(schema.items.id, itemId))
				.run();
		} else {
			if (Object.keys(shared).length) {
				db()
					.update(schema.items)
					.set({ ...shared, updatedAt: new Date() })
					.where(eq(schema.items.id, itemId))
					.run();
			}
			if (Object.keys(personal).length) setProgress(userId, item, personal);
		}
		if (move) remapStatuses(item, move.from, move.to, personal.status !== undefined ? userId : null);
		if (tagNames) writeTags(item.userId, itemId, tagNames);
	});
	reindexItem(itemId);
}

/** Whether anyone but `userId` has tracked the item: a status, rating, favorite, log or episode */
function othersTracked(itemId: number, userId: number) {
	return !!rawDb()
		.prepare(
			`SELECT 1 FROM items i WHERE i.id = @item AND (
				(i.user_id != @user AND (i.status IS NOT NULL OR i.rating IS NOT NULL OR i.favorite = 1))
				OR EXISTS (SELECT 1 FROM item_logs WHERE item_id = @item AND user_id != @user)
				OR EXISTS (SELECT 1 FROM episode_watches WHERE item_id = @item AND user_id != @user)
				OR EXISTS (SELECT 1 FROM item_progress WHERE item_id = @item AND user_id != @user
					AND (status IS NOT NULL OR rating IS NOT NULL OR favorite = 1)))`
		)
		.get({ item: itemId, user: userId });
}

/**
 * Whether the viewer may delete the item: always on their own list; on a list shared with them to
 * edit, only while nobody else has tracked it, so nobody loses their history.
 */
export function canDeleteItem(userId: number, item: ViewItem) {
	if (item.userId === userId) return true;
	return item.access === 'edit' && !othersTracked(item.id, userId);
}

/**
 * The database half of deleting an item (synchronous, so callers can run several inside one transaction).
 * Returns the item's image rows; their files are removed afterwards with deleteStoredFiles.
 */
export function deleteItemRows(userId: number, itemId: number) {
	const item = getItem(userId, itemId, 'edit');
	if (!canDeleteItem(userId, item)) {
		error(403, 'Others have tracked this, so only the list’s owner can delete it.');
	}
	const imgs = db()
		.select()
		.from(schema.images)
		.where(
			sql`${schema.images.itemId} = ${itemId} OR ${schema.images.logId} IN (SELECT id FROM item_logs WHERE item_id = ${itemId})`
		)
		.all();
	db().delete(schema.items).where(eq(schema.items.id, itemId)).run();
	return imgs;
}

export async function deleteItem(userId: number, itemId: number) {
	for (const img of deleteItemRows(userId, itemId)) await deleteStoredFiles(img);
}
