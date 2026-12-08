import { rawDb } from '../../db';

/**
 * A person's rating of an item is the average of their own rated logs (logs without a rating, and
 * everyone else's logs, don't count), rounded to a whole number on the 0–100 scale: logs rated 10 and
 * 100 give 55, shown as 5.5/10. It is kept on the item for the list's owner and in item_progress for
 * everyone else, so lists, sorting, filters and Compare can read it without working it out. Call it
 * whenever one of the person's logs on the item is added, changed, deleted or moved.
 */
export function refreshAverageRating(itemId: number, userId: number) {
	const sqlite = rawDb();
	const item = sqlite.prepare('SELECT user_id AS ownerId FROM items WHERE id = ?').get(itemId) as
		{ ownerId: number } | undefined;
	if (!item) return;
	const avg = (
		sqlite
			.prepare(
				'SELECT AVG(rating) AS a FROM item_logs WHERE item_id = ? AND user_id = ? AND rating IS NOT NULL'
			)
			.get(itemId, userId) as { a: number | null }
	).a;
	const rating = avg === null ? null : Math.round(avg);
	if (item.ownerId === userId) {
		sqlite.prepare('UPDATE items SET rating = ? WHERE id = ?').run(rating, itemId);
		return;
	}
	const r = sqlite
		.prepare('UPDATE item_progress SET rating = ? WHERE item_id = ? AND user_id = ?')
		.run(rating, itemId, userId);
	if (!r.changes && rating !== null) {
		sqlite
			.prepare('INSERT INTO item_progress (item_id, user_id, rating, updated_at) VALUES (?, ?, ?, ?)')
			.run(itemId, userId, rating, Date.now());
	}
}
