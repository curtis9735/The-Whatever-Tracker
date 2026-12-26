import { rawDb } from '../../db';
import { parseStatuses } from '../../json';
import { refreshAverageRating, refreshLastLogged } from '../items';
import { ALBUM_COLS, doneKeyOf, type AlbumRow } from './shared';
import { lastRequest } from './account';
import { lbLastRequest } from '../listenbrainz/shared';

// --- Deleting what was imported ---------------------------------------------------------------------

export interface DeleteResult {
	/** Listening logs removed */
	logs: number;
	/** Albums the import added that nobody had touched, now removed */
	items: number;
	/** Albums that got back the status they had before */
	restored: number;
}

class Rollback extends Error {
	constructor(public result: DeleteResult) {
		super('rollback');
	}
}

function deleteImported(userId: number): DeleteResult {
	const sqlite = rawDb();
	const logIds = (
		sqlite
			.prepare("SELECT DISTINCT item_id AS id FROM item_logs WHERE user_id = ? AND source = 'lastfm'")
			.all(userId) as {
			id: number;
		}[]
	).map((r) => r.id);
	// A day the person added something to is theirs: it stays, as an ordinary log
	sqlite
		.prepare(
			`UPDATE item_logs SET source = NULL, source_key = NULL,
				external = NULLIF(json_remove(external, '$.lastfm'), '{}')
			 WHERE user_id = ? AND source = 'lastfm' AND (
				rating IS NOT NULL OR notes != '' OR location != '' OR price IS NOT NULL OR play_id IS NOT NULL
				OR NULLIF(json_remove(external, '$.lastfm'), '{}') IS NOT NULL
				OR EXISTS (SELECT 1 FROM json_each(NULLIF(custom, '')) f WHERE f.value NOT IN ('', '[]'))
				OR EXISTS (SELECT 1 FROM images WHERE log_id = item_logs.id))`
		)
		.run(userId);
	const logs = sqlite
		.prepare("DELETE FROM item_logs WHERE user_id = ? AND source = 'lastfm'")
		.run(userId).changes;

	const albums = sqlite
		.prepare(`SELECT ${ALBUM_COLS} FROM lastfm_albums WHERE user_id = ? AND item_id IS NOT NULL`)
		.all(userId) as AlbumRow[];

	// Statuses the import moved to done go back to what they were, if they're still that
	let restored = 0;
	const itemOf = sqlite.prepare(
		'SELECT user_id AS ownerId, category_id AS categoryId, status FROM items WHERE id = ?'
	);
	const progressOf = sqlite.prepare('SELECT status FROM item_progress WHERE item_id = ? AND user_id = ?');
	const statusesOf = sqlite.prepare('SELECT statuses FROM categories WHERE id = ?');
	const setOwner = sqlite.prepare('UPDATE items SET status = ? WHERE id = ?');
	const setOther = sqlite.prepare('UPDATE item_progress SET status = ? WHERE item_id = ? AND user_id = ?');
	for (const a of albums) {
		if (!a.promoted) continue;
		const it = itemOf.get(a.itemId!) as
			{ ownerId: number; categoryId: number; status: string | null } | undefined;
		if (!it) continue;
		const mineOnItem = it.ownerId === userId;
		const current = mineOnItem
			? it.status
			: ((progressOf.get(a.itemId!, userId) as { status: string | null } | undefined)?.status ?? null);
		const done = doneKeyOf(parseStatuses((statusesOf.get(it.categoryId) as { statuses: string }).statuses));
		if (!done || current !== done) continue;
		if (mineOnItem) setOwner.run(a.statusBefore, a.itemId);
		else setOther.run(a.statusBefore, a.itemId, userId);
		// Only albums that were already there count as restored; ones the import created are just emptied
		if (!a.createdItem) restored++;
	}

	// Albums the import added that nobody has touched since: still as the import (and the details fill-in)
	// left them, so anything edited by hand is kept
	const untouched = sqlite.prepare(
		`SELECT 1 FROM items i WHERE i.id = @id
			AND i.title = @title AND i.subtitle IS @artist AND i.external_url IS @url
			AND (i.description IS NULL OR i.description = json_extract(i.metadata, '$.importedDescription'))
			AND i.barcode IS NULL AND i.custom IN ('{}', '')
			AND i.status IS NULL AND i.rating IS NULL AND i.favorite = 0 AND i.notes IS NULL
			AND NOT EXISTS (SELECT 1 FROM item_logs WHERE item_id = i.id)
			AND NOT EXISTS (SELECT 1 FROM item_progress p WHERE p.item_id = i.id
				AND (p.status IS NOT NULL OR p.rating IS NOT NULL OR p.favorite = 1 OR p.notes IS NOT NULL))
			AND NOT EXISTS (SELECT 1 FROM item_tags WHERE item_id = i.id)
			AND NOT EXISTS (SELECT 1 FROM images im WHERE im.item_id = i.id
				AND (im.kind != 'url_link' OR im.id IS NOT i.cover_image_id))
			AND NOT EXISTS (SELECT 1 FROM episode_watches WHERE item_id = i.id)
			AND NOT EXISTS (SELECT 1 FROM lastfm_albums o WHERE o.item_id = i.id AND o.user_id != @user)`
	);
	const drop = sqlite.prepare('DELETE FROM items WHERE id = ?');
	const gone = new Set<number>();
	for (const a of albums) {
		if (!a.createdItem || gone.has(a.itemId!)) continue;
		const url = `https://www.last.fm/music/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.title)}`;
		if (untouched.get({ id: a.itemId, user: userId, title: a.title, artist: a.artist, url })) {
			drop.run(a.itemId);
			gone.add(a.itemId!);
		}
	}

	sqlite.prepare('DELETE FROM lastfm_albums WHERE user_id = ?').run(userId);
	sqlite.prepare('DELETE FROM lastfm_accounts WHERE user_id = ?').run(userId);
	// ListenBrainz plays are part of what was imported: its account goes too, or it would read them all again
	sqlite.prepare('DELETE FROM listenbrainz_accounts WHERE user_id = ?').run(userId);
	for (const id of new Set(logIds)) {
		if (gone.has(id)) continue;
		refreshLastLogged(id, userId);
		refreshAverageRating(id, userId);
	}
	return { logs, items: gone.size, restored };
}

/** What deleteImportedListening would remove, without changing anything */
export function previewDeleteImported(userId: number): DeleteResult {
	try {
		rawDb().transaction(() => {
			throw new Rollback(deleteImported(userId));
		})();
	} catch (e) {
		if (e instanceof Rollback) return e.result;
		throw e;
	}
	return { logs: 0, items: 0, restored: 0 };
}

/**
 * Removes the listening logs this person imported (not ones they added to), gives back the statuses the
 * import changed, removes the albums the import added that nobody has touched, and disconnects.
 */
export function deleteImportedListening(userId: number): DeleteResult {
	const result = rawDb().transaction(() => deleteImported(userId))();
	lastRequest.delete(userId);
	lbLastRequest.delete(userId);
	return result;
}
