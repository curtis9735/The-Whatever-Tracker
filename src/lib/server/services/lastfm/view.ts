import { db, rawDb, schema } from '../../db';
import { ALBUM_KINDS } from '$lib/kinds';
import { listCategories } from '../categories';
import { listSharesOf } from '../access';
import { accountRow, type AccountRow } from './shared';

// --- Views --------------------------------------------------------------------------------

export type LastfmErrorCode = 'notfound' | 'private' | 'auth' | 'rate' | 'unreachable' | 'list' | 'other';

export interface LastfmAccountView {
	/** Only ever the signed-in person's own */
	username: string;
	categoryId: number | null;
	categoryName: string | null;
	syncEvery: 'hourly' | 'daily';
	journalMode: 'group' | 'hide' | 'all';
	/** 'importing': the first full import; 'syncing': catching up; 'naming': the one-time fill-in of track
	 * names; 'idle': up to date (or waiting to retry) */
	state: 'importing' | 'syncing' | 'naming' | 'idle';
	/** 0–99 while importing or filling in names, null when the total isn't known yet or nothing is running */
	percent: number | null;
	/** Plays read so far, of how many (when known), and the albums found so far */
	progress: { done: number; total: number | null; albums: number } | null;
	plays: number;
	albums: number;
	backfilled: boolean;
	/** ms since the epoch */
	lastSyncAt: number | null;
	nextSyncAt: number;
	error: { code: LastfmErrorCode; message: string; retryAt: number | null } | null;
	/** Albums the person deleted that a later play doesn't bring back */
	removedCount: number;
	connectedAt: number;
}

function errorText(a: AccountRow): string {
	switch (a.errorCode) {
		case 'auth':
			return "last.fm isn't accepting the API key (it now has to come from a paid Pro account). An admin needs to check it in Settings → Online lookups.";
		case 'notfound':
			return `There's no last.fm user called '${a.username}' any more. Stop syncing and connect again with the right name.`;
		case 'private':
			return `${a.username}'s listening history is private on last.fm. On last.fm open Settings → Privacy, untick 'Hide recent listening'.`;
		case 'rate':
			return 'last.fm is limiting requests right now.';
		case 'unreachable':
			return "Couldn't reach last.fm.";
		case 'list':
			return a.errorMessage || "You can't add to that list any more. Pick another list.";
		default:
			return a.errorMessage || 'Something went wrong talking to last.fm.';
	}
}

function removedCountOf(userId: number) {
	return (
		rawDb()
			.prepare(
				'SELECT COUNT(*) AS n FROM lastfm_albums WHERE user_id = ? AND item_id IS NULL AND linked_at IS NOT NULL'
			)
			.get(userId) as { n: number }
	).n;
}

function viewOf(a: AccountRow, now = Date.now()): LastfmAccountView {
	const sqlite = rawDb();
	const cat = a.categoryId
		? (sqlite.prepare('SELECT name FROM categories WHERE id = ?').get(a.categoryId) as
				{ name: string } | undefined)
		: undefined;
	const running = a.job !== null;
	const albumsNow = running
		? (
				sqlite.prepare('SELECT COUNT(*) AS n FROM lastfm_albums WHERE user_id = ?').get(a.userId) as {
					n: number;
				}
			).n
		: a.albums;
	const total = a.jobTotal && a.jobTotal > 0 ? a.jobTotal : null;
	const blocking = a.errorCode && a.errorCode !== 'list';
	const retryAt =
		a.nextSyncAt > now && a.errorCode !== 'auth' && a.errorCode !== 'notfound' ? a.nextSyncAt : null;
	return {
		username: a.username,
		categoryId: a.categoryId,
		categoryName: cat?.name ?? null,
		syncEvery: a.syncEvery,
		journalMode: a.journalMode,
		state:
			a.job === 'backfill'
				? 'importing'
				: a.job === 'sync'
					? 'syncing'
					: a.job === 'names'
						? 'naming'
						: 'idle',
		percent:
			(a.job === 'backfill' || a.job === 'names') && total
				? Math.min(99, Math.floor((a.jobDone / total) * 100))
				: null,
		progress: running ? { done: a.jobDone, total, albums: albumsNow } : null,
		plays: a.plays,
		albums: albumsNow,
		backfilled: !!a.backfilledAt,
		lastSyncAt: a.lastSyncAt ? a.lastSyncAt.getTime() : null,
		nextSyncAt: a.nextSyncAt,
		error: a.errorCode
			? { code: a.errorCode as LastfmErrorCode, message: errorText(a), retryAt: blocking ? retryAt : null }
			: null,
		removedCount: removedCountOf(a.userId),
		connectedAt: a.connectedAt.getTime()
	};
}

/** The person's own connection, or null. Nobody else's username is ever returned. */
export function getLastfmAccount(userId: number): LastfmAccountView | null {
	const a = accountRow(userId);
	return a ? viewOf(a) : null;
}

// --- Lists an import can go into ------------------------------------------------------------

export interface LastfmTargetList {
	id: number;
	name: string;
	icon: string;
	/** Their own list (otherwise shared with them to edit) */
	own: boolean;
	/** Whose list it is, when it isn't theirs */
	ownerName: string | null;
	/** The other people who see this list (for the sharing warnings) */
	otherPeople: string[];
	/** It already holds an album source (last.fm or MusicBrainz) */
	hasAlbumKind: boolean;
	/** It has a "done" status for plays to move albums to */
	hasDoneStatus: boolean;
	/** The one connecting picks first: their own first list with an album source */
	isDefault: boolean;
}

/** Lists the person can add to (their own, and lists shared with them to edit), album lists first */
export function lastfmTargetLists(userId: number): LastfmTargetList[] {
	const lists = listCategories(userId).filter((c) => c.access !== 'view');
	const out = lists.map((c) => {
		const own = c.access === 'owner';
		const shares = listSharesOf(c.id);
		// On somebody else's list only the owner is named: the warning adds "and anyone else it's shared with"
		const people = own ? shares.map((s) => s.displayName) : [c.ownerName ?? ''].filter(Boolean);
		return {
			id: c.id,
			name: c.name,
			icon: c.icon,
			own,
			ownerName: own ? null : c.ownerName,
			otherPeople: people,
			hasAlbumKind: c.providerKinds.some((k) => (ALBUM_KINDS as readonly string[]).includes(k)),
			hasDoneStatus: c.statuses.some((s) => s.group === 'done'),
			isDefault: false
		};
	});
	out.sort((a, b) => Number(b.hasAlbumKind) - Number(a.hasAlbumKind) || Number(b.own) - Number(a.own));
	const first = out.find((l) => l.own && l.hasAlbumKind);
	if (first) first.isDefault = true;
	return out;
}
