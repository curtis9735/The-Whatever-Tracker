import { eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { keys } from '../../settings';
import { foldName } from '../../providers/artist-images';
import { getRecentTracks, LastfmError, type Scrobble } from '../../providers/lastfm';
import { localDay } from '../items';
import {
	accountRow,
	resolveList,
	DAY,
	HOUR,
	PAGE,
	FULL_PAGE,
	OVERLAP_S,
	DEEP_OVERLAP_S,
	type AccountRow,
	type CursorPatch,
	type RunCache,
	type Work
} from './shared';
import { hasUnnamedPlays, startBackfill, startNames } from './jobs';
import { albumFinder, linkAndWrite, recountAlbums, relinkPending } from './link';

/**
 * Stores a page of plays and everything they cause, in one transaction together with the window
 * cursor. Plays already stored are ignored (the primary key), so re-running a window is harmless.
 * Plays without an album are skipped.
 */
export function applyScrobbles(
	userId: number,
	plays: Scrobble[],
	cursor: CursorPatch = {},
	run?: RunCache
): { inserted: number } {
	const sqlite = rawDb();
	return sqlite.transaction(() => {
		const a = accountRow(userId);
		if (!a) return { inserted: 0 };
		const now = Date.now();
		const { ctx, error } = resolveList(a);

		const albums = albumFinder(userId, a.username);
		const insertPlay = sqlite.prepare(
			'INSERT OR IGNORE INTO lastfm_scrobbles (user_id, uts, track_key, album_id, date, track) VALUES (?, ?, ?, ?, ?, ?)'
		);
		// A play seen again fills in the name it lacks; one that has a name keeps it. Counts never change.
		const nameIt = sqlite.prepare(
			'UPDATE lastfm_scrobbles SET track = ? WHERE user_id = ? AND uts = ? AND track_key = ? AND track IS NULL'
		);
		const work: Work = new Map();
		let inserted = 0;
		for (const p of plays) {
			if (!p.album || !p.artist) continue;
			const date = localDay(p.uts * 1000);
			const trackKey = `${foldName(p.artist)}|${foldName(p.track)}`;
			const name = p.track.trim() || null;
			const known = albums.find(p);
			const row = known ?? albums.create(p);
			const albumId = row.id;
			const r = insertPlay.run(userId, p.uts, trackKey, albumId, date, name);
			if (!r.changes) {
				if (name) nameIt.run(name, userId, p.uts, trackKey);
				// Already stored (an overlap re-read, maybe under another album name): leave no empty album behind
				if (!known) albums.discard(p, row);
				continue;
			}
			if (known) albums.fill(row, p);
			inserted++;
			const days = work.get(albumId);
			if (days instanceof Set) days.add(date);
			else work.set(albumId, new Set([date]));
		}
		if (ctx) linkAndWrite(userId, ctx, work, run);
		else recountAlbums(work.keys());

		// The cursor, the status and the errors
		const set: Partial<typeof schema.lastfmAccounts.$inferInsert> = {
			errorCode: error ? 'list' : null,
			errorMessage: error ?? null,
			errorCount: 0
		};
		if (cursor.jobTo !== undefined) set.jobTo = cursor.jobTo;
		if (cursor.jobTotal !== undefined) set.jobTotal = cursor.jobTotal;
		if (cursor.addDone) set.jobDone = a.jobDone + cursor.addDone;
		if (!error) set.nextSyncAt = a.job ? 0 : a.nextSyncAt;
		if (cursor.finish && a.job === 'names') {
			// The one-time name re-read: nothing about the history itself changes, only that it is done
			Object.assign(set, {
				namesAt: now,
				job: null,
				jobFrom: null,
				jobTo: null,
				jobEnd: null,
				jobTotal: null,
				jobDone: 0,
				nextSyncAt: 0
			});
		} else if (cursor.finish) {
			const totals = sqlite
				.prepare(
					`SELECT (SELECT COUNT(*) FROM lastfm_scrobbles WHERE user_id = @u) AS plays,
						(SELECT COUNT(*) FROM lastfm_albums WHERE user_id = @u) AS albums`
				)
				.get({ u: userId }) as { plays: number; albums: number };
			Object.assign(set, {
				syncedUntil: a.jobEnd ?? a.syncedUntil,
				backfilledAt: a.job === 'backfill' ? new Date(now) : a.backfilledAt,
				// The first full import has just read everything, so the next deep re-read is a day away
				...(a.job === 'backfill' ? { deepSyncAt: now } : {}),
				job: null,
				jobFrom: null,
				jobTo: null,
				jobEnd: null,
				jobTotal: null,
				jobDone: 0,
				lastSyncAt: new Date(now),
				nextSyncAt: now + (a.syncEvery === 'daily' ? DAY : HOUR),
				plays: totals.plays,
				albums: totals.albums,
				// A backfill that began before names were kept still has unnamed plays: the names job reads them
				...(a.job === 'backfill' ? { namesAt: hasUnnamedPlays(userId) ? null : now } : {})
			});
		}
		db().update(schema.lastfmAccounts).set(set).where(eq(schema.lastfmAccounts.userId, userId)).run();
		return { inserted };
	})();
}

// --- Reading the history ------------------------------------------------------------------------

/** Retry delay after a failed call, per last.fm's error: see the table in the design */
export function retryDelay(code: string, errorCount: number): number | null {
	const n = Math.max(0, errorCount - 1);
	switch (code) {
		case 'auth':
		case 'notfound':
			return null; // paused until the key is saved again / the person reconnects
		case 'private':
			return DAY;
		case 'rate':
			return Math.min(HOUR, 5 * 60_000 * 2 ** n);
		default:
			return Math.min(HOUR, 60_000 * 2 ** n);
	}
}

export function recordError(userId: number, e: unknown) {
	const a = accountRow(userId);
	if (!a) return;
	const code = e instanceof LastfmError ? e.code : 'other';
	const count = a.errorCount + 1;
	const delay = retryDelay(code, count);
	db()
		.update(schema.lastfmAccounts)
		.set({
			errorCode: code,
			errorMessage: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
			errorCount: count,
			nextSyncAt: delay === null ? Date.now() + DAY : Date.now() + delay
		})
		.where(eq(schema.lastfmAccounts.userId, userId))
		.run();
	if (!(e instanceof LastfmError)) console.error('[lastfm] sync failed', e);
}

/** An error that stops the account until something changes: the key, or the username */
const isPaused = (a: AccountRow) => a.errorCode === 'auth' || a.errorCode === 'notfound';

/**
 * One request of an account's history: starts the window job if none runs, reads one page, stores it.
 * 'more': call again; 'done': the window just finished; 'idle': nothing to do now (or it failed and is
 * waiting to retry).
 */
export async function runPage(
	userId: number,
	signal?: AbortSignal,
	run?: RunCache
): Promise<'more' | 'done' | 'idle'> {
	let a = accountRow(userId);
	if (!a || isPaused(a)) return 'idle';
	const now = Date.now();
	if (a.nextSyncAt > now) return 'idle';
	if (!keys().lastfmKey) return 'idle';

	// The list works again (shared again, or picked): plays recorded without one get their albums now
	if (a.errorCode === 'list') relinkPending(userId, run);

	if (!a.job) {
		// Albums waiting for a list (or brought back) are placed before reading more
		relinkPending(userId, run);
		if (!a.backfilledAt) {
			startBackfill(userId);
		} else if (a.namesAt === null && hasUnnamedPlays(userId)) {
			startNames(userId);
		} else {
			if (a.namesAt === null) {
				// Nothing to fill in (or nothing stored): there is no names job to run, ever
				db()
					.update(schema.lastfmAccounts)
					.set({ namesAt: now })
					.where(eq(schema.lastfmAccounts.userId, userId))
					.run();
			}
			const nowS = Math.floor(now / 1000);
			const deep = now - a.deepSyncAt >= DAY;
			const jobFrom = Math.max(0, a.syncedUntil - (deep ? DEEP_OVERLAP_S : OVERLAP_S));
			db()
				.update(schema.lastfmAccounts)
				.set({
					job: 'sync',
					jobFrom,
					jobTo: nowS,
					jobEnd: nowS,
					jobTotal: null,
					jobDone: 0,
					...(deep ? { deepSyncAt: now } : {})
				})
				.where(eq(schema.lastfmAccounts.userId, userId))
				.run();
		}
		a = accountRow(userId)!;
	}

	const jobFrom = a.jobFrom ?? 0;
	const jobTo = a.jobTo ?? 0;
	const from = jobFrom + 1;
	// The window is empty (its end moved below its start): there is nothing left to read
	if (jobTo < from) {
		try {
			applyScrobbles(userId, [], { finish: true }, run);
		} catch (e) {
			recordError(userId, e);
			return 'idle';
		}
		return 'done';
	}

	let page: Awaited<ReturnType<typeof getRecentTracks>>;
	const plays: Scrobble[] = [];
	let last: Scrobble[];
	try {
		const ask = (n: number) =>
			getRecentTracks(
				a.username,
				{ from: jobFrom ? from : undefined, to: jobTo, limit: PAGE, page: n },
				signal
			);
		page = await ask(1);
		plays.push(...page.plays);
		last = page.plays;
		// A full page that is all one second (the cursor's) hides more plays of that second behind it:
		// moving the cursor below it would lose them, so read on through the same window first
		for (let n = 2; n <= MAX_SAME_SECOND_PAGES && isOneSecond(last, jobTo); n++) {
			last = (await ask(n)).plays;
			plays.push(...last);
		}
	} catch (e) {
		if (signal?.aborted) return 'idle';
		recordError(userId, e);
		return 'idle';
	}

	const minUts = plays.length ? Math.min(...plays.map((p) => p.uts)) : null;
	const finished = minUts === null || minUts <= jobFrom || last.length < FULL_PAGE;
	const cursor: CursorPatch = {
		addDone: plays.length,
		jobTo: minUts === null ? jobTo : minUts < jobTo ? minUts : jobTo - 1,
		finish: finished
	};
	if (a.jobTotal === null) cursor.jobTotal = page.total;
	try {
		applyScrobbles(userId, plays, cursor, run);
	} catch (e) {
		recordError(userId, e);
		return 'idle';
	}
	return finished ? 'done' : 'more';
}

/** A full page whose plays all happened in the second `uts` */
const isOneSecond = (page: Scrobble[], uts: number) =>
	page.length >= FULL_PAGE && page.every((p) => p.uts === uts);

/** Safety stop for one second with an absurd number of plays (200 each) */
const MAX_SAME_SECOND_PAGES = 100;
