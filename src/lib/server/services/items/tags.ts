import { and, asc, eq, sql } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { reindexItem } from '../../search/local';
import { ME, seesList } from '../access';

/** Tags on the items of a list (for a shared list, the ones its owner and editors gave them), by name */
export function listCategoryTags(categoryId: number): string[] {
	return (
		rawDb()
			.prepare(
				`SELECT DISTINCT t.name FROM tags t JOIN item_tags it ON it.tag_id = t.id JOIN items i ON i.id = it.item_id
				 WHERE i.category_id = ? ORDER BY t.name`
			)
			.all(categoryId) as { name: string }[]
	).map((t) => t.name);
}

export function parseTagInput(raw: string | null | undefined): string[] {
	if (!raw) return [];
	return Array.from(
		new Set(
			raw
				.split(',')
				.map((t) => t.trim().replace(/\s+/g, ' ').slice(0, 40))
				.filter(Boolean)
		)
	).slice(0, 30);
}

/**
 * The database half of setTags (synchronous, no search reindex), so a caller can run it inside its own
 * transaction and reindex once that has committed. It nests safely inside an outer transaction.
 */
export function writeTags(ownerId: number, itemId: number, names: string[]) {
	db().transaction(() => {
		db().delete(schema.itemTags).where(eq(schema.itemTags.itemId, itemId)).run();
		for (const name of names) {
			db().insert(schema.tags).values({ userId: ownerId, name }).onConflictDoNothing().run();
			const tag = db()
				.select({ id: schema.tags.id })
				.from(schema.tags)
				.where(and(eq(schema.tags.userId, ownerId), eq(schema.tags.name, name)))
				.get();
			if (tag) db().insert(schema.itemTags).values({ itemId, tagId: tag.id }).onConflictDoNothing().run();
		}
		// Drop tags nobody uses any more
		db()
			.delete(schema.tags)
			.where(
				and(
					eq(schema.tags.userId, ownerId),
					sql`NOT EXISTS (SELECT 1 FROM item_tags WHERE item_tags.tag_id = tags.id)`
				)
			)
			.run();
	});
}

/** Tags belong to the list's owner (`ownerId`), like its items */
export function setTags(ownerId: number, itemId: number, names: string[]) {
	writeTags(ownerId, itemId, names);
	reindexItem(itemId);
}

export function getItemTags(itemId: number) {
	return db()
		.select({ name: schema.tags.name })
		.from(schema.itemTags)
		.innerJoin(schema.tags, eq(schema.tags.id, schema.itemTags.tagId))
		.where(eq(schema.itemTags.itemId, itemId))
		.orderBy(asc(schema.tags.name))
		.all()
		.map((t) => t.name);
}

/** Tag suggestions: pass the list owner's id (tags belong to the owner of the list an item is on) */
export function listUserTags(userId: number) {
	return db()
		.select({ name: schema.tags.name })
		.from(schema.tags)
		.where(eq(schema.tags.userId, userId))
		.orderBy(asc(schema.tags.name))
		.all()
		.map((t) => t.name);
}

/**
 * Tag suggestions for an item on `ownerId`'s list: all of the owner's tags for the owner; for anyone
 * else only tags used on lists they can see (the owner's other lists stay private).
 */
export function tagSuggestions(viewerId: number, ownerId: number) {
	if (viewerId === ownerId) return listUserTags(ownerId);
	return (
		rawDb()
			.prepare(
				`SELECT DISTINCT t.name FROM ${ME} CROSS JOIN tags t
				 JOIN item_tags it ON it.tag_id = t.id JOIN items i ON i.id = it.item_id
				 JOIN categories c ON c.id = i.category_id
				 WHERE t.user_id = ? AND ${seesList()} ORDER BY t.name`
			)
			.all(viewerId, ownerId) as { name: string }[]
	).map((t) => t.name);
}
