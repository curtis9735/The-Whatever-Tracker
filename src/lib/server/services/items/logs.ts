import { and, eq } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import { db, rawDb, schema } from '../../db';
import { reindexItem } from '../../search/local';
import { deleteStoredFiles } from '../../images/store';
import { listAccess } from '../access';
import type { StatusDef } from '$lib/types';
import { EPISODE_ORDER } from '$lib/episodes';
import type { Progress } from './types';
import { getItem, setProgress } from './crud';
import { refreshAverageRating } from './ratings';

// --- Logs ---------------------------------------------------------------------------

export interface LogInput {
	date: string;
	rating?: number | null;
	notes?: string | null;
	location?: string | null;
	price?: number | null;
	custom?: Record<string, unknown>;
	external?: Record<string, unknown> | null;
}

/** One of the viewer's own logs, while its item's list is still theirs or shared with them */
export function getOwnedLog(userId: number, logId: number) {
	const log = db()
		.select()
		.from(schema.itemLogs)
		.where(and(eq(schema.itemLogs.id, logId), eq(schema.itemLogs.userId, userId)))
		.get();
	const item = log && db().select().from(schema.items).where(eq(schema.items.id, log.itemId)).get();
	if (!log || !item || !listAccess(userId, item.categoryId)) error(404, 'Log not found');
	return log;
}

/** First status in the "done" group, used to auto-advance planned items when they get logged. */
export function firstDoneStatus(statuses: StatusDef[]) {
	return statuses.find((s) => s.group === 'done')?.key ?? null;
}

export interface LogOptions {
	/** Move a planned item to the first "done" status (off for episode check-ins, which set it themselves) */
	promote?: boolean;
	/** Runs in the same transaction as the log write (e.g. saving which episode the log is for) */
	withLog?: (logId: number) => void;
}

/** Logs are each person's own: anyone the list is shared with, even to view, keeps theirs */
export function addLog(
	userId: number,
	itemId: number,
	input: LogInput,
	statuses: StatusDef[],
	{ promote = true, withLog }: LogOptions = {}
) {
	const item = getItem(userId, itemId);
	const log = db().transaction(() => {
		const row = db()
			.insert(schema.itemLogs)
			.values({
				itemId,
				userId,
				date: input.date,
				rating: input.rating ?? null,
				notes: input.notes || null,
				location: input.location || null,
				price: input.price ?? null,
				custom: input.custom ?? {},
				external: input.external ?? null
			})
			.returning()
			.get();
		withLog?.(row.id);
		return row;
	});

	const patch: Progress = {};
	const group = statuses.find((s) => s.key === item.status)?.group;
	if (promote && (!item.status || group === 'planned')) {
		const done = firstDoneStatus(statuses);
		if (done) patch.status = done;
	}
	setProgress(userId, item, patch);
	refreshLastLogged(itemId, userId);
	refreshAverageRating(itemId, userId);
	reindexItem(itemId);
	return log;
}

export function updateLog(
	userId: number,
	logId: number,
	input: LogInput,
	{ withLog }: Pick<LogOptions, 'withLog'> = {}
) {
	const log = getOwnedLog(userId, logId);
	db().transaction(() => {
		db()
			.update(schema.itemLogs)
			.set({
				date: input.date,
				rating: input.rating ?? null,
				notes: input.notes || null,
				location: input.location || null,
				price: input.price ?? null,
				custom: input.custom ?? {},
				...(input.external !== undefined ? { external: input.external } : {})
			})
			.where(eq(schema.itemLogs.id, logId))
			.run();
		withLog?.(logId);
	});
	refreshLastLogged(log.itemId, userId);
	refreshAverageRating(log.itemId, userId);
	reindexItem(log.itemId);
	return log;
}

export async function deleteLog(userId: number, logId: number) {
	const log = getOwnedLog(userId, logId);
	const imgs = db().select().from(schema.images).where(eq(schema.images.logId, logId)).all();
	db().delete(schema.itemLogs).where(eq(schema.itemLogs.id, logId)).run();
	for (const img of imgs) await deleteStoredFiles(img);
	refreshLastLogged(log.itemId, userId);
	refreshAverageRating(log.itemId, userId);
	reindexItem(log.itemId);
	return log;
}

/** `[count, first, last, title]` of the episodes a log is for, read with parseLogEpisodes */
export const logEpisodesSql = (log: string) =>
	`(SELECT json_array(COUNT(*), MIN(w.season * ${EPISODE_ORDER} + w.episode),
		MAX(w.season * ${EPISODE_ORDER} + w.episode), MAX(w.title)) FROM episode_watches w WHERE w.log_id = ${log}.id)`;

/** The date of someone's latest log of an item, kept with their progress */
export function refreshLastLogged(itemId: number, userId: number) {
	const sqlite = rawDb();
	const item = sqlite.prepare('SELECT user_id AS ownerId FROM items WHERE id = ?').get(itemId) as
		{ ownerId: number } | undefined;
	if (!item) return;
	const last = (
		sqlite
			.prepare('SELECT MAX(date) AS d FROM item_logs WHERE item_id = ? AND user_id = ?')
			.get(itemId, userId) as {
			d: string | null;
		}
	).d;
	if (item.ownerId === userId) {
		sqlite.prepare('UPDATE items SET last_logged_at = ? WHERE id = ?').run(last, itemId);
		return;
	}
	const r = sqlite
		.prepare('UPDATE item_progress SET last_logged_at = ? WHERE item_id = ? AND user_id = ?')
		.run(last, itemId, userId);
	if (!r.changes && last) {
		sqlite
			.prepare('INSERT INTO item_progress (item_id, user_id, last_logged_at, updated_at) VALUES (?, ?, ?, ?)')
			.run(itemId, userId, last, Date.now());
	}
}
