import { eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { getListens, LB_PAGE, ListenbrainzError } from '../../providers/listenbrainz';
import type { Scrobble } from '../../providers/lastfm';
import { resolveList, type RunCache } from '../lastfm/shared';
import { relinkPending } from '../lastfm/link';
import { storePlays } from '../lastfm/plays';
import { retryDelay } from '../lastfm/sync';
import { accountRow, DAY, HOUR, OVERLAP_S, type AccountRow } from './shared';

/** How the running read moves in the same transaction that stores a page */
export interface PagePatch {
	/** The next page's max_ts */
	cursorTs: number | null;
	/** The newest listened_at seen so far in this read */
	newest: number | null;
	/** The read is complete */
	finish: boolean;
}

/**
 * Stores a page of listens and the read's cursor in one transaction. Listens at or before the account's
 * `startFrom` are ignored. Already stored listens (and ones the other service stored within two
 * minutes) are skipped, so re-running a page, or an overlap, adds nothing.
 */
export function applyListens(
	userId: number,
	plays: Scrobble[],
	patch: PagePatch,
	run?: RunCache
): { found: number; added: number; skipped: number } {
	return rawDb().transaction(() => {
		const a = accountRow(userId);
		if (!a) return { found: 0, added: 0, skipped: 0 };
		const now = Date.now();
		const { ctx, error } = resolveList(a);
		const fresh = plays.filter((p) => p.uts > a.startFrom);
		const { inserted, skipped } = storePlays(userId, fresh, {
			source: 'listenbrainz',
			username: null, // that name is last.fm's, and is what refuses a different last.fm account later
			ctx,
			run
		});

		const set: Partial<typeof schema.listenbrainzAccounts.$inferInsert> = {
			// The hourly sync asks for the newest page, mostly read before: only what is new counts there
			found: a.found + (a.job === 'sync' ? inserted : fresh.length),
			added: a.added + inserted,
			skipped: a.skipped + (a.job === 'sync' ? 0 : skipped),
			errorCode: error ? 'list' : null,
			errorMessage: error ?? null,
			errorCount: 0,
			cursorTs: patch.cursorTs,
			jobEnd: Math.max(a.jobEnd ?? 0, patch.newest ?? 0) || null
		};
		if (patch.finish) {
			Object.assign(set, {
				syncedUntil: Math.max(a.syncedUntil, set.jobEnd ?? 0),
				backfilledAt: a.job === 'backfill' ? new Date(now) : a.backfilledAt,
				job: null,
				jobFloor: null,
				cursorTs: null,
				jobEnd: null,
				lastSyncAt: new Date(now),
				nextSyncAt: now + HOUR
			});
		}
		db()
			.update(schema.listenbrainzAccounts)
			.set(set)
			.where(eq(schema.listenbrainzAccounts.userId, userId))
			.run();
		return { found: fresh.length, added: inserted, skipped };
	})();
}

function recordError(userId: number, e: unknown) {
	const a = accountRow(userId);
	if (!a) return;
	const code = e instanceof ListenbrainzError ? e.code : 'other';
	const count = a.errorCount + 1;
	const delay = retryDelay(code, count);
	// A rate limit says when to come back
	const wait = Math.max(delay ?? DAY, e instanceof ListenbrainzError ? (e.retryAfterMs ?? 0) : 0);
	db()
		.update(schema.listenbrainzAccounts)
		.set({
			errorCode: code,
			errorMessage: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
			errorCount: count,
			nextSyncAt: Date.now() + wait
		})
		.where(eq(schema.listenbrainzAccounts.userId, userId))
		.run();
	if (!(e instanceof ListenbrainzError)) console.error('[listenbrainz] sync failed', e);
}

/**
 * The account was disconnected, or connected again, since `a` was read. A new connection is a new row:
 * its time is stored to the millisecond, and the name and start are compared as well.
 */
function replaced(a: AccountRow) {
	const b = accountRow(a.userId);
	return (
		!b ||
		b.connectedAt.getTime() !== a.connectedAt.getTime() ||
		b.username !== a.username ||
		b.startFrom !== a.startFrom
	);
}

/**
 * One request of an account's history: starts the read if none runs, reads one page, stores it.
 * 'more': call again; 'done': the read just finished; 'idle': nothing to do now (or it failed and is
 * waiting to retry).
 */
export async function runListenbrainzPage(
	userId: number,
	signal?: AbortSignal,
	run?: RunCache
): Promise<'more' | 'done' | 'idle'> {
	let a = accountRow(userId);
	if (!a || a.errorCode === 'notfound') return 'idle';
	const now = Date.now();
	if (a.nextSyncAt > now) return 'idle';

	// The list works again (shared again, or picked): listens recorded without one get their albums now
	if (a.errorCode === 'list') relinkPending(userId, run, a);

	if (!a.job) {
		relinkPending(userId, run, a);
		const backfill = !a.backfilledAt;
		db()
			.update(schema.listenbrainzAccounts)
			.set({
				job: backfill ? 'backfill' : 'sync',
				jobFloor: backfill ? a.startFrom : Math.max(a.startFrom, a.syncedUntil - OVERLAP_S),
				cursorTs: null,
				jobEnd: null
			})
			.where(eq(schema.listenbrainzAccounts.userId, userId))
			.run();
		a = accountRow(userId)!;
	}

	const floor = a.jobFloor ?? 0;
	let page: Awaited<ReturnType<typeof getListens>>;
	try {
		page = await getListens(a.username, { maxTs: a.cursorTs ?? undefined }, signal);
	} catch (e) {
		if (signal?.aborted) return 'idle';
		if (replaced(a)) return 'more';
		recordError(userId, e);
		return 'idle';
	}
	// What was read belongs to the old connection: the next call reads the new one
	if (replaced(a)) return 'more';

	// Done on an empty page or one that reached the floor. A short page isn't taken as the end:
	// the API may cap a page below what was asked.
	const finished = page.oldest === null || page.oldest <= floor;
	// max_ts is exclusive. A page cut by its size may have left more listens of its oldest second behind:
	// that second is read again (stored listens are skipped). Otherwise the page was whole. Either way
	// the cursor must move on.
	const cut = page.returned >= LB_PAGE;
	const next =
		page.oldest === null
			? a.cursorTs
			: cut && (a.cursorTs === null || page.oldest + 1 < a.cursorTs)
				? page.oldest + 1
				: page.oldest;
	try {
		applyListens(userId, page.plays, { cursorTs: next, newest: page.newest, finish: finished }, run);
	} catch (e) {
		recordError(userId, e);
		return 'idle';
	}
	return finished ? 'done' : 'more';
}
