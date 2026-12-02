import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config';
import { rawDb } from '../db';
import { reindexItem } from '../search/local';
import { localDay, refreshAverageRating, refreshLastLogged } from './items';

/*
 * One-time move to "ratings and notes live on logs".
 *
 * Before, an item had one overall rating and one block of personal notes per person (the owner's on
 * the item, everyone else's in item_progress). Now a person's rating is the average of their rated
 * logs, and the item's text box is its shared description. This puts what was there onto logs so
 * nothing is lost:
 *
 *  - Notes go on the person's most recent log of the item (below what that log says, unless it already
 *    says it), or on a new log when they have none.
 *  - A rating goes on their most recent log without a rating, or on a new log, when none of their logs
 *    has a rating yet (when one does, their logs' ratings are the rating and the old overall one is
 *    dropped).
 *  - A person who needs a new log for both gets ONE log holding both. New logs are dated the day the
 *    item was added, have no source, and are marked {"migrated":"ratings-v1"}.
 *
 * Then the old item notes are emptied and every stored average is worked out again. It runs once
 * (a flag in app_settings), after copying the database to tracker-before-ratings-YYYYMMDD.db in the
 * backups folder. That name isn't one the daily backups use, so they never delete it.
 */

export const RATINGS_MIGRATION_FLAG = 'ratings_on_logs_v1';
export const MIGRATED_MARK = { migrated: 'ratings-v1' } as const;

interface Holder {
	itemId: number;
	userId: number;
	notes: string | null;
	rating: number | null;
	createdAt: number;
}

interface LogRow {
	id: number;
	notes: string | null;
	rating: number | null;
}

export interface RatingsMigrationResult {
	ran: boolean;
	/** Notes put on a log that was already there */
	notesMoved: number;
	/** Ratings put on a log that was already there */
	ratingsMoved: number;
	/** Logs made because the person had none (or none that fit) */
	logsCreated: number;
	backup: string | null;
}

function stamp(d: Date) {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** Copies the database next to the daily backups, under a name they don't prune. Returns the path. */
function backUpFirst(now: Date): string | null {
	const sqlite = rawDb();
	if (!sqlite.prepare('SELECT 1 FROM items LIMIT 1').get()) return null; // a new install has nothing to protect
	const { backupsDir } = cfg();
	fs.mkdirSync(backupsDir, { recursive: true });
	const file = path.join(backupsDir, `tracker-before-ratings-${stamp(now)}.db`);
	if (!fs.existsSync(file)) {
		sqlite.prepare('VACUUM INTO ?').run(file);
		console.log(`[migrate] wrote ${file}`);
	}
	return file;
}

/** Appends `text` to a log's notes (a blank line between), unless they already say it */
function withNote(current: string | null, text: string) {
	if (!current?.trim()) return text;
	if (current.includes(text)) return current;
	return `${current}\n\n${text}`;
}

/**
 * Runs the migration if it hasn't run. Safe to call on every start: when the flag is set it does
 * nothing. If the backup can't be written it throws without changing anything (it tries again next start).
 */
export function migrateRatingsToLogs(now = new Date()): RatingsMigrationResult {
	const sqlite = rawDb();
	const done = sqlite.prepare('SELECT 1 FROM app_settings WHERE key = ?').get(RATINGS_MIGRATION_FLAG);
	const result: RatingsMigrationResult = {
		ran: false,
		notesMoved: 0,
		ratingsMoved: 0,
		logsCreated: 0,
		backup: null
	};
	if (done) return result;
	result.backup = backUpFirst(now);

	const holders = sqlite
		.prepare(
			`SELECT i.id AS itemId, i.user_id AS userId, i.notes, i.rating, i.created_at AS createdAt
			 FROM items i WHERE i.notes IS NOT NULL OR i.rating IS NOT NULL
			 UNION ALL
			 SELECT p.item_id, p.user_id, p.notes, p.rating, i.created_at
			 FROM item_progress p JOIN items i ON i.id = p.item_id
			 WHERE p.notes IS NOT NULL OR p.rating IS NOT NULL
			 ORDER BY 1, 2`
		)
		.all() as Holder[];

	const logsOf = sqlite.prepare(
		'SELECT id, notes, rating FROM item_logs WHERE item_id = ? AND user_id = ? ORDER BY date DESC, id DESC'
	);
	const setLog = sqlite.prepare('UPDATE item_logs SET notes = ?, rating = ? WHERE id = ?');
	const addLog = sqlite.prepare(
		`INSERT INTO item_logs (item_id, user_id, date, rating, notes, custom, external, source, source_key, created_at)
		 VALUES (?, ?, ?, ?, ?, '{}', ?, NULL, NULL, ?)`
	);

	const touched = new Set<number>();
	const pairs: [number, number][] = [];
	sqlite.transaction(() => {
		for (const h of holders) {
			const text = h.notes?.trim() || null;
			const rating = h.rating;
			touched.add(h.itemId);
			if (!text && rating === null) continue;
			const logs = logsOf.all(h.itemId, h.userId) as LogRow[];
			// A rating is only kept when none of their logs has one
			const wantRating = rating !== null && !logs.some((l) => l.rating !== null);
			if (!logs.length) {
				addLog.run(
					h.itemId,
					h.userId,
					localDay(h.createdAt),
					wantRating ? rating : null,
					text,
					JSON.stringify(MIGRATED_MARK),
					Date.now()
				);
				result.logsCreated++;
				pairs.push([h.itemId, h.userId]);
				continue;
			}
			if (text) {
				const latest = logs[0];
				const next = withNote(latest.notes, text);
				if (next !== latest.notes) {
					setLog.run(next, latest.rating, latest.id);
					latest.notes = next;
					result.notesMoved++;
				}
			}
			if (wantRating) {
				const target = logs.find((l) => l.rating === null)!;
				setLog.run(target.notes, rating, target.id);
				result.ratingsMoved++;
			}
			pairs.push([h.itemId, h.userId]);
		}

		for (const [itemId, userId] of pairs) refreshLastLogged(itemId, userId);
		sqlite.prepare('UPDATE items SET notes = NULL WHERE notes IS NOT NULL').run();
		sqlite.prepare('UPDATE item_progress SET notes = NULL WHERE notes IS NOT NULL').run();

		// Every stored average, worked out again from the logs (owners' on the item, everyone else's
		// in item_progress). Someone whose old overall rating was dropped, or whose logs now say another
		// number, gets the right one.
		const everyone = sqlite
			.prepare(
				`SELECT item_id AS itemId, user_id AS userId FROM item_logs GROUP BY item_id, user_id
				 UNION SELECT id, user_id FROM items WHERE rating IS NOT NULL
				 UNION SELECT item_id, user_id FROM item_progress WHERE rating IS NOT NULL`
			)
			.all() as { itemId: number; userId: number }[];
		for (const e of everyone) refreshAverageRating(e.itemId, e.userId);

		sqlite
			.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)')
			.run(RATINGS_MIGRATION_FLAG, '1', Date.now());
	})();

	// The search index no longer holds item notes, and the moved text is now on logs
	for (const id of touched) reindexItem(id);
	result.ran = true;
	console.log(
		`[migrate] ratings and notes moved onto logs: ${result.notesMoved} notes and ${result.ratingsMoved} ratings on existing logs, ${result.logsCreated} new logs`
	);
	return result;
}
