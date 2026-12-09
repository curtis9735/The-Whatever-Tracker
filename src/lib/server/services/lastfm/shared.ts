import { eq } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { parseStatuses } from '../../json';
import type { AlbumIndex } from '../../album-match';
import type { StatusDef } from '$lib/types';
import { listAccess } from '../access';

/*
 * Listening history from last.fm. Every person connects their own username. Their plays are stored in
 * lastfm_scrobbles; each album they've played becomes an item in the list they picked (unless it
 * matches one already there), with one log per album per listening day. The history is read through
 * one "window job": plays from `jobFrom` (exclusive) up to `jobEnd`, newest first, 200 per request,
 * with `jobTo` as the cursor. A backfill is the window 0…now; an incremental sync is syncedUntil…now;
 * the one-time "names" job (for plays stored before readable track names were kept) is 0…now again.
 * A page's plays and the cursor move are committed together, so a restart resumes exactly there.
 */

export const PAGE = 200;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** A full page is 200 plays, 199 when the "now playing" entry (dropped by the parser) was part of it */
export const FULL_PAGE = PAGE - 1;
/**
 * Phones and scrobblers submit plays late, with their old timestamps (last.fm takes them up to about two
 * weeks back). So a sync doesn't start exactly at the watermark: it re-reads the last two days, and once
 * a day the last two weeks. Plays already stored are ignored, so this costs requests, not duplicates.
 */
export const OVERLAP_S = 2 * 86_400;
export const DEEP_OVERLAP_S = 14 * 86_400;

/** Something wrong with what the person asked for (shown as is) */
export class LastfmUserError extends Error {
	constructor(
		message: string,
		public code: 'setup' | 'user' | 'private' | 'list' | 'busy' | 'other' = 'other'
	) {
		super(message);
	}
}

export const NOT_SET_UP = "last.fm isn't set up yet. Ask an admin to add an API key.";

export type AccountRow = typeof schema.lastfmAccounts.$inferSelect;

export function accountRow(userId: number): AccountRow | undefined {
	return db().select().from(schema.lastfmAccounts).where(eq(schema.lastfmAccounts.userId, userId)).get();
}

// --- The list an account puts albums in -----------------------------------------------------

export interface ListCtx {
	categoryId: number;
	ownerId: number;
	name: string;
	statuses: StatusDef[];
}

/** What an account (last.fm's or ListenBrainz's) says about where its albums go */
export type ListAccount = Pick<AccountRow, 'userId' | 'categoryId'>;

/** The list, if the account still has one it may add to; otherwise why not */
export function resolveList(
	a: ListAccount
): { ctx: ListCtx; error?: undefined } | { ctx: null; error: string } {
	if (!a.categoryId) return { ctx: null, error: "You can't add to a list any more. Pick another list." };
	const c = rawDb()
		.prepare('SELECT id, user_id AS ownerId, name, statuses FROM categories WHERE id = ?')
		.get(a.categoryId) as { id: number; ownerId: number; name: string; statuses: string } | undefined;
	const access = c ? listAccess(a.userId, c.id) : null;
	if (!c || (access !== 'owner' && access !== 'edit')) {
		return { ctx: null, error: `You can't add to '${c?.name ?? 'that list'}' any more. Pick another list.` };
	}
	return { ctx: { categoryId: c.id, ownerId: c.ownerId, name: c.name, statuses: parseStatuses(c.statuses) } };
}

/** The person may write to the list: it's theirs, or shared with them to edit */
export function canEdit(userId: number, categoryId: number) {
	const access = listAccess(userId, categoryId);
	return access === 'owner' || access === 'edit';
}
export const doneKeyOf = (statuses: StatusDef[]) => statuses.find((s) => s.group === 'done')?.key ?? null;

// --- Writing plays --------------------------------------------------------------------------

/** What one tick of the scheduler remembers between pages, so a long import doesn't re-read the list each page */
export interface RunCache {
	indexes: Map<number, AlbumIndex>;
}

export const newRunCache = (): RunCache => ({ indexes: new Map() });

/** How the window cursor moves in the same transaction that stores a page */
export interface CursorPatch {
	jobTo?: number;
	jobTotal?: number | null;
	addDone?: number;
	/** The window is complete: sync is up to date, the job ends */
	finish?: boolean;
}

export interface AlbumRow {
	id: number;
	userId: number;
	key: string;
	artist: string;
	title: string;
	mbid: string | null;
	imageUrl: string | null;
	itemId: number | null;
	linkedAt: number | null;
	createdItem: number;
	promoted: number;
	statusBefore: string | null;
	plays: number;
	firstUts: number | null;
	lastUts: number | null;
}

export const ALBUM_COLS = `id, user_id AS userId, key, artist, title, mbid, image_url AS imageUrl, item_id AS itemId,
	linked_at AS linkedAt, created_item AS createdItem, promoted, status_before AS statusBefore, plays,
	first_uts AS firstUts, last_uts AS lastUts`;

/** Which days (YYYY-MM-DD) of an album need their log written: some, or 'all' of them */
export type Work = Map<number, Set<string> | 'all'>;
