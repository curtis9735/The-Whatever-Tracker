import { eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { parseKinds } from '../../json';
import { keys } from '../../settings';
import { getRecentTracks, getUserInfo, LastfmError } from '../../providers/lastfm';
import { createCategoryFromTemplate } from '../categories';
import { accountRow, LastfmUserError, NOT_SET_UP } from './shared';
import { startBackfill } from './jobs';
import { getLastfmAccount, lastfmTargetLists, type LastfmAccountView } from './view';
import { relinkPending } from './link';
import { kickLastfm } from './scheduler';

/** The last.fm name listening was imported from, when some is still stored; null when nothing is */
function importedFrom(userId: number, current?: string): string | null {
	const sqlite = rawDb();
	// Only last.fm's own plays: ListenBrainz and Plex share these tables and belong to no last.fm name
	const any = sqlite
		.prepare("SELECT 1 FROM lastfm_scrobbles WHERE user_id = ? AND source = 'lastfm' LIMIT 1")
		.get(userId);
	if (!any) return null;
	if (current) return current;
	const named = sqlite
		.prepare('SELECT username FROM lastfm_albums WHERE user_id = ? AND username IS NOT NULL LIMIT 1')
		.get(userId) as { username: string } | undefined;
	return named?.username ?? null;
}

/** The person has last.fm plays of albums on this list (what "Most played" needs) */
export function hasPlaysInCategory(userId: number, categoryId: number): boolean {
	return !!rawDb()
		.prepare(
			`SELECT 1 FROM lastfm_albums a JOIN items i ON i.id = a.item_id
			 WHERE a.user_id = ? AND i.category_id = ? AND a.plays > 0 LIMIT 1`
		)
		.get(userId, categoryId);
}

/** Some listening is stored, from any source (the page then offers to delete it, also with no account) */
export function hasImportedListening(userId: number): boolean {
	return !!rawDb().prepare('SELECT 1 FROM lastfm_albums WHERE user_id = ? LIMIT 1').get(userId);
}

const USERNAME = /^[A-Za-z][\w-]{1,14}$/;

/** Makes sure an owned list can hold albums from last.fm */
export function allowAlbumKind(userId: number, categoryId: number) {
	const c = rawDb()
		.prepare('SELECT user_id AS ownerId, provider_kinds AS kinds FROM categories WHERE id = ?')
		.get(categoryId) as { ownerId: number; kinds: string } | undefined;
	if (!c || c.ownerId !== userId) return;
	const kinds = parseKinds(c.kinds);
	if (kinds.includes('lastfm:album')) return;
	db()
		.update(schema.categories)
		.set({ providerKinds: [...kinds, 'lastfm:album'] })
		.where(eq(schema.categories.id, categoryId))
		.run();
}

export function pickableList(userId: number, categoryId: number) {
	if (!lastfmTargetLists(userId).some((l) => l.id === categoryId)) {
		throw new LastfmUserError("You can't add albums to that list.", 'list');
	}
}

/**
 * Checks the username (and that its history is public), then starts importing it. `categoryId`: the
 * list to put albums in, or 'new' for a fresh "Music" list. Connecting again replaces the old account:
 * the same history never doubles, as a play is identified by who, when and which track.
 */
export async function connectLastfm(
	userId: number,
	input: { username: string; categoryId: number | 'new' },
	signal?: AbortSignal
): Promise<LastfmAccountView> {
	if (!keys().lastfmKey) throw new LastfmUserError(NOT_SET_UP, 'setup');
	const typed = input.username.trim();
	if (!USERNAME.test(typed)) throw new LastfmUserError(`There's no last.fm user called '${typed}'.`, 'user');
	if (input.categoryId !== 'new') pickableList(userId, input.categoryId);

	let name: string;
	try {
		name = (await getUserInfo(typed, signal)).name;
		await getRecentTracks(name, { limit: 1 }, signal);
	} catch (e) {
		if (e instanceof LastfmError) {
			if (e.code === 'notfound')
				throw new LastfmUserError(`There's no last.fm user called '${typed}'.`, 'user');
			if (e.code === 'private') {
				throw new LastfmUserError(
					`${typed}'s listening history is private on last.fm. On last.fm open Settings → Privacy, untick 'Hide recent listening', then try again.`,
					'private'
				);
			}
			if (e.code === 'auth') throw new LastfmUserError(NOT_SET_UP, 'setup');
			throw new LastfmUserError("Couldn't reach last.fm. Try again in a minute.", 'other');
		}
		throw e;
	}

	const existing = accountRow(userId);
	const same = existing && existing.username.toLowerCase() === name.toLowerCase();
	// Names can't be changed on last.fm, so a different one is a different person: their plays would merge with these
	const imported = importedFrom(userId, existing?.username);
	if (imported && imported.toLowerCase() !== name.toLowerCase()) {
		throw new LastfmUserError(
			`You've imported listening from ${imported}. To connect ${name} instead, first delete the imported listening below.`,
			'user'
		);
	}
	// A new list (if asked for), its album setting and the account are saved together or not at all
	db().transaction(() => {
		const id =
			input.categoryId === 'new' ? createCategoryFromTemplate(userId, 'albums').id : input.categoryId;
		allowAlbumKind(userId, id);
		const values = {
			userId,
			username: name,
			categoryId: id,
			errorCode: null,
			errorMessage: null,
			errorCount: 0,
			nextSyncAt: 0
		};
		if (existing && same) {
			db().update(schema.lastfmAccounts).set(values).where(eq(schema.lastfmAccounts.userId, userId)).run();
		} else {
			// Replacing the account: a failed insert must not leave the person with none
			db().delete(schema.lastfmAccounts).where(eq(schema.lastfmAccounts.userId, userId)).run();
			db().insert(schema.lastfmAccounts).values(values).run();
		}
	});
	// A new account, or one that never finished its first import, starts from the beginning
	const fresh = accountRow(userId)!;
	if (!fresh.backfilledAt && !fresh.job) startBackfill(userId);
	kickLastfm();
	return getLastfmAccount(userId)!;
}

export function updateLastfmSettings(
	userId: number,
	patch: { categoryId?: number; syncEvery?: 'hourly' | 'daily'; journalMode?: 'group' | 'hide' | 'all' }
): LastfmAccountView {
	const a = accountRow(userId);
	if (!a) throw new LastfmUserError("last.fm isn't connected.", 'other');
	const set: Partial<typeof schema.lastfmAccounts.$inferInsert> = {};
	if (patch.syncEvery === 'hourly' || patch.syncEvery === 'daily') set.syncEvery = patch.syncEvery;
	if (patch.journalMode === 'group' || patch.journalMode === 'hide' || patch.journalMode === 'all') {
		set.journalMode = patch.journalMode;
	}
	if (patch.categoryId !== undefined && (patch.categoryId !== a.categoryId || a.errorCode === 'list')) {
		pickableList(userId, patch.categoryId);
		allowAlbumKind(userId, patch.categoryId);
		set.categoryId = patch.categoryId;
		// Plays recorded while there was no list catch up on the next run
		if (a.errorCode === 'list') {
			set.errorCode = null;
			set.errorMessage = null;
		}
		set.nextSyncAt = a.job ? a.nextSyncAt : 0;
	}
	if (Object.keys(set).length) {
		db().update(schema.lastfmAccounts).set(set).where(eq(schema.lastfmAccounts.userId, userId)).run();
	}
	if (set.categoryId) {
		relinkPending(userId);
		kickLastfm();
	}
	return getLastfmAccount(userId)!;
}

export const lastRequest = new Map<number, number>();

/** "Sync now": not while one runs, and at most once a minute */
export function requestSync(userId: number, now = Date.now()): { started: boolean; reason?: string } {
	const a = accountRow(userId);
	if (!a) return { started: false, reason: "last.fm isn't connected." };
	if (!keys().lastfmKey) return { started: false, reason: NOT_SET_UP };
	if (a.job && !a.errorCode) return { started: false, reason: 'A sync is already running.' };
	if (now - (lastRequest.get(userId) ?? 0) < 60_000) {
		return { started: false, reason: 'Please wait a minute between syncs.' };
	}
	lastRequest.set(userId, now);
	db()
		.update(schema.lastfmAccounts)
		.set({ nextSyncAt: 0, errorCode: null, errorMessage: null, errorCount: 0 })
		.where(eq(schema.lastfmAccounts.userId, userId))
		.run();
	kickLastfm();
	return { started: true };
}

/** Forgets the username and stops syncing. Everything imported so far stays. */
export function disconnectLastfm(userId: number) {
	db().delete(schema.lastfmAccounts).where(eq(schema.lastfmAccounts.userId, userId)).run();
	lastRequest.delete(userId);
}

/**
 * A new API key was saved: accounts that were paused because the old one was rejected start again.
 * Returns how many.
 */
export function resetLastfmAuthErrors(): number {
	const r = rawDb()
		.prepare(
			`UPDATE lastfm_accounts SET error_code = NULL, error_message = NULL, error_count = 0, next_sync_at = 0
			 WHERE error_code = 'auth'`
		)
		.run();
	return r.changes;
}

// --- Removed albums ----------------------------------------------------------------------------

/** Brings deleted albums back, with logs for every day they were played. Returns how many. */
export function readdRemovedAlbums(userId: number): number {
	// Un-hiding the albums and linking them again are one step: a failure leaves them as they were
	return rawDb().transaction(() => {
		const sqlite = rawDb();
		const r = sqlite
			.prepare(
				'UPDATE lastfm_albums SET linked_at = NULL WHERE user_id = ? AND item_id IS NULL AND linked_at IS NOT NULL'
			)
			.run(userId);
		if (!r.changes) return 0;
		const n = relinkPending(userId);
		if (!n) {
			// No list to put them in right now: they come back once one is picked
			db()
				.update(schema.lastfmAccounts)
				.set({ nextSyncAt: 0 })
				.where(eq(schema.lastfmAccounts.userId, userId))
				.run();
		}
		return r.changes;
	})();
}
