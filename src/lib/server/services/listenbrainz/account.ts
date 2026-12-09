import { eq } from 'drizzle-orm';
import { db, schema } from '../../db';
import { ListenbrainzError, userExists } from '../../providers/listenbrainz';
import { createCategoryFromTemplate } from '../categories';
import { allowAlbumKind, pickableList } from '../lastfm/account';
import { relinkPending } from '../lastfm/link';
import { accountRow, lbLastRequest, ListenbrainzUserError } from './shared';
import { getListenbrainzAccount, newestPlayUts, type ListenbrainzAccountView } from './view';
import { kickListenbrainz } from './scheduler';

export { lastfmTargetLists as listenbrainzTargetLists } from '../lastfm/view';

/** ListenBrainz (MusicBrainz) names: a single word of letters, digits and a few marks, no slashes or spaces */
const USERNAME = /^[^\s/\\?#%]{1,64}$/;

/**
 * Checks the username, then starts importing its listens. `categoryId`: the list to put albums in, or
 * 'new' for a fresh "Music" list. `mode`: 'after' imports only what is newer than the person's newest
 * play (so listening from last.fm or an earlier import isn't read again), 'all' reads the whole history.
 * Connecting again replaces the account; plays already stored are never counted twice.
 */
export async function connectListenbrainz(
	userId: number,
	input: { username: string; categoryId: number | 'new'; mode: 'after' | 'all' },
	signal?: AbortSignal
): Promise<ListenbrainzAccountView> {
	const typed = input.username.trim();
	if (!USERNAME.test(typed)) {
		throw new ListenbrainzUserError(`There's no ListenBrainz user called '${typed}'.`, 'user');
	}
	if (input.mode !== 'after' && input.mode !== 'all') {
		throw new ListenbrainzUserError('Choose which listens to import.', 'other');
	}
	if (input.categoryId !== 'new') pickableList(userId, input.categoryId);

	try {
		await userExists(typed, signal);
	} catch (e) {
		if (e instanceof ListenbrainzError) {
			if (e.code === 'notfound') {
				throw new ListenbrainzUserError(`There's no ListenBrainz user called '${typed}'.`, 'user');
			}
			throw new ListenbrainzUserError("Couldn't reach ListenBrainz. Try again in a minute.", 'other');
		}
		throw e;
	}

	// 'after': everything up to the newest play already stored is left out
	const startFrom = input.mode === 'after' ? (newestPlayUts(userId) ?? 0) : 0;
	// A new list (if asked for), its album setting and the account are saved together or not at all
	db().transaction(() => {
		const id =
			input.categoryId === 'new' ? createCategoryFromTemplate(userId, 'albums').id : input.categoryId;
		allowAlbumKind(userId, id);
		// Replacing the account: a failed insert must not leave the person with none
		db().delete(schema.listenbrainzAccounts).where(eq(schema.listenbrainzAccounts.userId, userId)).run();
		db()
			.insert(schema.listenbrainzAccounts)
			.values({
				userId,
				username: typed,
				categoryId: id,
				startFrom,
				job: 'backfill',
				jobFloor: startFrom,
				nextSyncAt: 0
			})
			.run();
	});
	lbLastRequest.delete(userId);
	kickListenbrainz();
	return getListenbrainzAccount(userId)!;
}

export function updateListenbrainzSettings(
	userId: number,
	patch: { categoryId?: number }
): ListenbrainzAccountView {
	const a = accountRow(userId);
	if (!a) throw new ListenbrainzUserError("ListenBrainz isn't connected.", 'other');
	if (patch.categoryId !== undefined && (patch.categoryId !== a.categoryId || a.errorCode === 'list')) {
		pickableList(userId, patch.categoryId);
		allowAlbumKind(userId, patch.categoryId);
		const set: Partial<typeof schema.listenbrainzAccounts.$inferInsert> = {
			categoryId: patch.categoryId,
			// A running import carries on; otherwise the next sync catches up now
			nextSyncAt: a.job ? a.nextSyncAt : 0
		};
		// Plays recorded while there was no list catch up on the next run
		if (a.errorCode === 'list') Object.assign(set, { errorCode: null, errorMessage: null });
		db()
			.update(schema.listenbrainzAccounts)
			.set(set)
			.where(eq(schema.listenbrainzAccounts.userId, userId))
			.run();
		relinkPending(userId, undefined, accountRow(userId));
		kickListenbrainz();
	}
	return getListenbrainzAccount(userId)!;
}

/** "Sync now": not while the import runs, and at most once a minute */
export function requestListenbrainzSync(
	userId: number,
	now = Date.now()
): { started: boolean; reason?: string } {
	const a = accountRow(userId);
	if (!a) return { started: false, reason: "ListenBrainz isn't connected." };
	if (a.job && !a.errorCode) return { started: false, reason: 'A sync is already running.' };
	if (now - (lbLastRequest.get(userId) ?? 0) < 60_000) {
		return { started: false, reason: 'Please wait a minute between syncs.' };
	}
	lbLastRequest.set(userId, now);
	db()
		.update(schema.listenbrainzAccounts)
		.set({ nextSyncAt: 0, errorCode: null, errorMessage: null, errorCount: 0 })
		.where(eq(schema.listenbrainzAccounts.userId, userId))
		.run();
	kickListenbrainz();
	return { started: true };
}

/** Forgets the username and stops syncing. Everything imported so far stays. */
export function disconnectListenbrainz(userId: number) {
	db().delete(schema.listenbrainzAccounts).where(eq(schema.listenbrainzAccounts.userId, userId)).run();
	lbLastRequest.delete(userId);
}
