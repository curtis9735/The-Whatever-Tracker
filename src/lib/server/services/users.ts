import fs from 'node:fs/promises';
import path from 'node:path';
import { asc, count, eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../db';
import { cfg } from '../config';
import { deleteStoredFiles } from '../images/store';
import { reindexItem } from '../search/local';
import { userCount } from '../auth';
import type { User } from '../db/schema';

export type SetAdminResult = { ok: true } | { ok: false; reason: 'not-found' | 'last-admin' };

export function getUserById(id: number): User | null {
	return db().select().from(schema.users).where(eq(schema.users.id, id)).get() ?? null;
}

export function findUserByUsername(username: string): User | null {
	return db().select().from(schema.users).where(eq(schema.users.username, username)).get() ?? null;
}

export function adminCount() {
	return db().select({ n: count() }).from(schema.users).where(eq(schema.users.isAdmin, true)).get()?.n ?? 0;
}

/** Everyone with an account, how many items they have, and how many of their lists they share. */
export function listUsers() {
	const users = db()
		.select({
			id: schema.users.id,
			username: schema.users.username,
			displayName: schema.users.displayName,
			isAdmin: schema.users.isAdmin,
			createdAt: schema.users.createdAt
		})
		.from(schema.users)
		.orderBy(asc(schema.users.createdAt))
		.all();
	const counts = new Map(
		db()
			.select({ userId: schema.items.userId, n: count() })
			.from(schema.items)
			.groupBy(schema.items.userId)
			.all()
			.map((r) => [r.userId, r.n])
	);
	// Lists each person shares with others, which go for everyone if their account is deleted
	const shared = new Map(
		(
			rawDb()
				.prepare(
					`SELECT c.user_id AS userId, COUNT(DISTINCT c.id) AS n FROM categories c
					 JOIN list_shares s ON s.category_id = c.id GROUP BY c.user_id`
				)
				.all() as { userId: number; n: number }[]
		).map((r) => [r.userId, r.n])
	);
	return users.map((u) => ({
		...u,
		items: counts.get(u.id) ?? 0,
		sharedLists: shared.get(u.id) ?? 0
	}));
}

/** Makes an account; null when the username is already taken. */
export function createUser(input: {
	username: string;
	displayName: string;
	passwordHash: string;
	isAdmin?: boolean;
}): User | null {
	if (findUserByUsername(input.username)) return null;
	return db()
		.insert(schema.users)
		.values({
			username: input.username,
			displayName: input.displayName,
			passwordHash: input.passwordHash,
			isAdmin: input.isAdmin ?? false
		})
		.returning()
		.get();
}

/**
 * Makes the very first account (an admin), unless someone beat us to it. The check, the insert and
 * `afterCreate` (which clears the setup code) run in one synchronous transaction, so two simultaneous
 * setups can't both slip past the "no accounts yet" check and make two admins.
 */
export function createFirstAdmin(
	input: { username: string; displayName: string; passwordHash: string },
	afterCreate: () => void
): User | null {
	return rawDb().transaction(() => {
		if (userCount() > 0) return null;
		const created = db()
			.insert(schema.users)
			.values({ ...input, isAdmin: true })
			.returning()
			.get();
		afterCreate();
		return created;
	})();
}

/** Gives or takes away admin rights. The last admin can't be demoted. */
export function setAdmin(id: number, isAdmin: boolean): SetAdminResult {
	const user = getUserById(id);
	if (!user) return { ok: false, reason: 'not-found' };
	if (user.isAdmin && !isAdmin && adminCount() <= 1) return { ok: false, reason: 'last-admin' };
	db().update(schema.users).set({ isAdmin }).where(eq(schema.users.id, id)).run();
	return { ok: true };
}

export function setPasswordHash(id: number, passwordHash: string) {
	db().update(schema.users).set({ passwordHash }).where(eq(schema.users.id, id)).run();
}

export function setDisplayName(id: number, displayName: string) {
	db().update(schema.users).set({ displayName }).where(eq(schema.users.id, id)).run();
}

export function markOnboarded(id: number) {
	db().update(schema.users).set({ onboarded: true }).where(eq(schema.users.id, id)).run();
}

/**
 * Deletes an account with everything it owns (the database cascades), then its uploaded files.
 * The last admin can't be deleted.
 */
export async function deleteUser(
	id: number
): Promise<{ ok: true; username: string } | { ok: false; reason: 'not-found' | 'last-admin' }> {
	const user = getUserById(id);
	if (!user) return { ok: false, reason: 'not-found' };
	if (user.isAdmin && adminCount() <= 1) return { ok: false, reason: 'last-admin' };
	// Their lists go with them, and so do other people's logs on those lists: those logs' photos
	// are in their writers' folders, so they're removed one by one
	const othersPhotos = rawDb()
		.prepare(
			`SELECT im.path, im.thumb_path AS thumbPath FROM images im
			 JOIN item_logs l ON l.id = im.log_id JOIN items i ON i.id = l.item_id
			 WHERE i.user_id = ? AND im.user_id != ?`
		)
		.all(id, id) as { path: string | null; thumbPath: string | null }[];
	// Their logs on other people's items go too, so those items' search entries must be rebuilt
	const loggedOn = rawDb()
		.prepare(
			`SELECT DISTINCT l.item_id AS id FROM item_logs l JOIN items i ON i.id = l.item_id
			 WHERE l.user_id = ? AND i.user_id != ?`
		)
		.all(id, id) as { id: number }[];
	db().delete(schema.users).where(eq(schema.users.id, id)).run();
	for (const item of loggedOn) reindexItem(item.id);
	await fs.rm(path.join(cfg().uploadsDir, `u${id}`), { recursive: true, force: true });
	for (const img of othersPhotos) await deleteStoredFiles(img);
	return { ok: true, username: user.username };
}
