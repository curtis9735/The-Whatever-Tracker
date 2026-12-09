import { rawDb } from '../../db';
import { accountRow, type AccountRow } from './shared';

export type ListenbrainzErrorCode = 'notfound' | 'rate' | 'unreachable' | 'list' | 'other';

export interface ListenbrainzAccountView {
	/** Only ever the signed-in person's own */
	username: string;
	categoryId: number | null;
	categoryName: string | null;
	/** 'importing': the first history import is running or waiting to retry; 'idle': up to date, the
	 * hourly sync runs; 'error': something needs a look (see `error`) */
	status: 'importing' | 'idle' | 'error';
	error: { code: ListenbrainzErrorCode; message: string; retryAt: number | null } | null;
	/** Plays at or before this (unix seconds) were not imported; 0: everything is */
	startFrom: number;
	/** The newest listen stored (unix seconds); 0: none yet */
	syncedUntil: number;
	/** Where the import has read back to (unix seconds), while importing; null before the first page */
	readBackTo: number | null;
	/** The first import has finished */
	backfilled: boolean;
	/** Listens read, ones not added (already there, or the same listen as one from last.fm), ones added */
	found: number;
	skipped: number;
	added: number;
	/** ms since the epoch */
	lastSyncAt: number | null;
	nextSyncAt: number;
	connectedAt: number;
	/** The newest play of any source the person has (unix seconds), or null: "after your last play on …" */
	lastPlayUts: number | null;
}

/** The newest play the person has stored, from either service (unix seconds), or null */
export function newestPlayUts(userId: number): number | null {
	const r = rawDb().prepare('SELECT MAX(uts) AS u FROM lastfm_scrobbles WHERE user_id = ?').get(userId) as {
		u: number | null;
	};
	return r.u;
}

function errorText(a: AccountRow): string {
	switch (a.errorCode) {
		case 'notfound':
			return `There's no ListenBrainz user called '${a.username}' any more. Disconnect and connect again with the right name.`;
		case 'rate':
			return 'ListenBrainz is limiting requests right now.';
		case 'unreachable':
			return "Couldn't reach ListenBrainz.";
		case 'list':
			return a.errorMessage || "You can't add to that list any more. Pick another list.";
		default:
			return a.errorMessage || 'Something went wrong talking to ListenBrainz.';
	}
}

function viewOf(a: AccountRow, now = Date.now()): ListenbrainzAccountView {
	const cat = a.categoryId
		? (rawDb().prepare('SELECT name FROM categories WHERE id = ?').get(a.categoryId) as
				{ name: string } | undefined)
		: undefined;
	const retryAt =
		a.nextSyncAt > now && a.errorCode !== 'notfound' && a.errorCode !== 'list' ? a.nextSyncAt : null;
	return {
		username: a.username,
		categoryId: a.categoryId,
		categoryName: cat?.name ?? null,
		status: a.errorCode ? 'error' : !a.backfilledAt ? 'importing' : 'idle',
		error: a.errorCode
			? { code: a.errorCode as ListenbrainzErrorCode, message: errorText(a), retryAt }
			: null,
		startFrom: a.startFrom,
		syncedUntil: a.syncedUntil,
		readBackTo: a.job === 'backfill' ? a.cursorTs : null,
		backfilled: !!a.backfilledAt,
		found: a.found,
		skipped: a.skipped,
		added: a.added,
		lastSyncAt: a.lastSyncAt ? a.lastSyncAt.getTime() : null,
		nextSyncAt: a.nextSyncAt,
		connectedAt: a.connectedAt.getTime(),
		lastPlayUts: newestPlayUts(a.userId)
	};
}

/** The person's own connection, or null. Nobody else's username is ever returned. */
export function getListenbrainzAccount(userId: number): ListenbrainzAccountView | null {
	const a = accountRow(userId);
	return a ? viewOf(a) : null;
}
