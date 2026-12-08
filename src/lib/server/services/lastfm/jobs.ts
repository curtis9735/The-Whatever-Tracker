import { eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';

export function startBackfill(userId: number) {
	const nowS = Math.floor(Date.now() / 1000);
	db()
		.update(schema.lastfmAccounts)
		.set({
			job: 'backfill',
			jobFrom: 0,
			jobTo: nowS,
			jobEnd: nowS,
			jobTotal: null,
			jobDone: 0,
			nextSyncAt: 0,
			errorCode: null,
			errorMessage: null,
			errorCount: 0
		})
		.where(eq(schema.lastfmAccounts.userId, userId))
		.run();
}

/** Some stored play has no readable track name yet (stored before names were kept) */
export function hasUnnamedPlays(userId: number): boolean {
	return !!rawDb()
		.prepare('SELECT 1 FROM lastfm_scrobbles WHERE user_id = ? AND track IS NULL LIMIT 1')
		.get(userId);
}

/** The one-time re-read of the whole history that fills in track names (a window job like a backfill) */
export function startNames(userId: number) {
	const nowS = Math.floor(Date.now() / 1000);
	db()
		.update(schema.lastfmAccounts)
		.set({ job: 'names', jobFrom: 0, jobTo: nowS, jobEnd: nowS, jobTotal: null, jobDone: 0, nextSyncAt: 0 })
		.where(eq(schema.lastfmAccounts.userId, userId))
		.run();
}
