import { eq } from 'drizzle-orm';
import { db, schema } from '../../db';
import { LastfmUserError } from '../lastfm/shared';

/*
 * Listening history from ListenBrainz (listenbrainz.org). The plays go through the same pipeline as
 * last.fm's (../lastfm/plays.ts): same tables, same albums, same day logs. The history is read newest
 * first with max_ts as the cursor, 1000 listens per request. A backfill reads back to `startFrom`;
 * the hourly sync reads back to an hour before the newest play it stored. A page's plays and the
 * cursor move are committed together, so a restart resumes exactly there.
 */

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Listens can reach ListenBrainz late (offline players): a sync re-reads this much before its newest play */
export const OVERLAP_S = 3600;

export type AccountRow = typeof schema.listenbrainzAccounts.$inferSelect;

export function accountRow(userId: number): AccountRow | undefined {
	return db()
		.select()
		.from(schema.listenbrainzAccounts)
		.where(eq(schema.listenbrainzAccounts.userId, userId))
		.get();
}

/** Something wrong with what the person asked for (shown as is). Also a LastfmUserError, as it is the same kind of message. */
export class ListenbrainzUserError extends LastfmUserError {}

/** When each person last asked for a sync (at most once a minute) */
export const lbLastRequest = new Map<number, number>();
