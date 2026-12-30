import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db, rawDb, schema } from '../../db';
import { getCategoryById } from '../categories';
import { logHasSecret, sealedFromMe } from '../sealed';
import { withoutPrivate } from '../price';
import { localDay } from '../../day';
import { parseObject } from '../../json';
import type { Item } from '../../db/schema';
import type { LogPhoto } from '$lib/images';
import { EPISODE_ORDER, parseLogEpisodes, type LogEpisodes } from '$lib/episodes';
import { canDeleteItem, getItem } from './crud';
import { logEpisodesSql } from './logs';
import { getItemTags } from './tags';

/** The item page: the item with the viewer's progress, their own logs, and everyone else's progress */
export function getItemDetail(userId: number, itemId: number) {
	const item = getItem(userId, itemId);
	const cat = getCategoryById(userId, item.categoryId);
	const logs = db()
		.select()
		.from(schema.itemLogs)
		.where(and(eq(schema.itemLogs.itemId, itemId), eq(schema.itemLogs.userId, userId)))
		.orderBy(desc(schema.itemLogs.date), desc(schema.itemLogs.id))
		.all();
	const logIds = logs.map((l) => l.id);
	const itemImages = db()
		.select()
		.from(schema.images)
		.where(eq(schema.images.itemId, itemId))
		.orderBy(asc(schema.images.id))
		.all();
	const logImages = logIds.length
		? db()
				.select()
				.from(schema.images)
				.where(inArray(schema.images.logId, logIds))
				.orderBy(asc(schema.images.id))
				.all()
		: [];
	const cover = itemImages.find((i) => i.id === item.coverImageId) ?? itemImages[0] ?? null;
	const episodes = new Map(
		(
			rawDb()
				.prepare(
					`SELECT l.id, ${logEpisodesSql('l')} AS ep FROM item_logs l
					 WHERE l.item_id = ? AND l.user_id = ? AND EXISTS (SELECT 1 FROM episode_watches w WHERE w.log_id = l.id)`
				)
				.all(itemId, userId) as { id: number; ep: string }[]
		).map((r) => [r.id, parseLogEpisodes(r.ep)])
	);
	const members = householdProgress(userId, item, Date.now(), true);
	const household = members.filter((m) => m.tracked);
	return {
		item,
		...cat,
		tags: getItemTags(itemId),
		images: itemImages,
		cover,
		logs: logs.map((l) => ({
			...l,
			images: logImages.filter((i) => i.logId === l.id),
			episodes: episodes.get(l.id) ?? null
		})),
		listening: listeningOf(userId, itemId),
		household,
		/** Everyone else on the list, tracked or not (for the comparison on the item page) */
		members,
		canDelete: canDeleteItem(userId, item)
	};
}

/**
 * "Show without rating": the viewer sees what others thought of this one item although they haven't
 * rated it (sealed.ts). Anyone who can see the item may; doing it again changes nothing.
 */
export function showWithoutRating(userId: number, itemId: number) {
	getItem(userId, itemId);
	rawDb().prepare('INSERT OR IGNORE INTO item_unseals (item_id, user_id) VALUES (?, ?)').run(itemId, userId);
}

/** The viewer's own last.fm plays of an item: how many, and the day of the latest (server-local YYYY-MM-DD) */
export interface Listening {
	plays: number;
	lastPlayed: string | null;
}

function listeningOf(userId: number, itemId: number): Listening | null {
	const r = rawDb()
		.prepare(
			`SELECT SUM(plays) AS plays, MAX(last_uts) AS lastUts FROM lastfm_albums WHERE user_id = ? AND item_id = ?`
		)
		.get(userId, itemId) as { plays: number | null; lastUts: number | null };
	if (!r.plays) return null;
	return { plays: r.plays, lastPlayed: r.lastUts ? localDay(r.lastUts * 1000) : null };
}

export { localDay };

export interface HouseholdLog {
	id: number;
	date: string;
	rating: number | null;
	notes: string | null;
	location: string | null;
	custom: Record<string, unknown>;
	episodes: LogEpisodes | null;
	/** Empty while sealed from the viewer */
	images: LogPhoto[];
	/** The game night this log is for */
	playId: number | null;
	/** An imported last.fm log: how many tracks it covers */
	external: { lastfm: { plays: number } } | null;
	/** It has a rating, notes, fields or photos that are sealed from the viewer, so they're left out */
	sealed: boolean;
}

/** Someone else's progress on an item of a shared list */
export interface HouseholdProgress {
	userId: number;
	name: string;
	/** The list is theirs */
	owner: boolean;
	status: string | null;
	rating: number | null;
	favorite: boolean;
	/** What they thought is sealed from the viewer: status, rating, favorite and notes are left out */
	sealed: boolean;
	/** They have a rating, sealed or not */
	rated: boolean;
	lastLoggedAt: string | null;
	/** Their last.fm plays of it (0 when they haven't imported any) */
	plays: number;
	/** Their latest logs, newest first (at most 50) */
	logs: HouseholdLog[];
	logCount: number;
	/** Shows linked to TMDB: how many episodes they've watched, and the furthest one */
	episodesWatched: number;
	furthest: { season: number; episode: number } | null;
	/** Their live check-in on it ("Watching now"), if they have one running or paused */
	watching: HouseholdWatching | null;
	/** They have a status, rating, favorite, logs, watched episodes or a live check-in on it */
	tracked: boolean;
}

export interface HouseholdWatching {
	season: number | null;
	episode: number | null;
	episodeTitle: string | null;
	endsAt: number;
	pausedAt: number | null;
	durationMs: number;
}

/**
 * Everyone else who has the item's list (its owner, and who it's shared with) and has tracked the
 * item, or is watching it right now; with `all`, the ones who haven't tracked it too. What is sealed
 * from the viewer (sealed.ts) never leaves here.
 */
export function householdProgress(
	viewerId: number,
	item: Pick<Item, 'id' | 'userId' | 'categoryId'>,
	now = Date.now(),
	all = false
) {
	const sqlite = rawDb();
	const people = sqlite
		.prepare(
			`SELECT u.id AS userId, u.display_name AS name, u.id = @owner AS owner,
				IIF(u.id = @owner, i.status, p.status) AS status, IIF(u.id = @owner, i.rating, p.rating) AS rating,
				IIF(u.id = @owner, i.favorite, COALESCE(p.favorite, 0)) AS favorite,
				IIF(u.id = @owner, i.last_logged_at, p.last_logged_at) AS lastLoggedAt,
				${sealedFromMe('u.id')} AS sealed
			 FROM (SELECT @viewer AS id) me CROSS JOIN users u JOIN items i ON i.id = @item
			 LEFT JOIN item_progress p ON p.item_id = i.id AND p.user_id = u.id
			 WHERE u.id != @viewer AND (u.id = @owner OR u.id IN (SELECT user_id FROM list_shares WHERE category_id = @list))
			 ORDER BY u.id != @owner, u.display_name COLLATE NOCASE`
		)
		.all({ owner: item.userId, item: item.id, viewer: viewerId, list: item.categoryId }) as (Omit<
		HouseholdProgress,
		| 'logs'
		| 'logCount'
		| 'episodesWatched'
		| 'furthest'
		| 'owner'
		| 'favorite'
		| 'watching'
		| 'plays'
		| 'tracked'
		| 'sealed'
		| 'rated'
	> & { owner: number; favorite: number; sealed: number })[];
	const logsOf = sqlite.prepare(
		`SELECT l.id, l.date, l.rating, l.notes, l.location, l.custom, l.play_id AS playId,
			${logEpisodesSql('l')} AS ep,
			json_extract(l.external, '$.lastfm.plays') AS fmPlays, ${logHasSecret('l')} AS secret
		 FROM item_logs l WHERE l.item_id = ? AND l.user_id = ? ORDER BY l.date DESC, l.id DESC LIMIT 50`
	);
	const photosOf = sqlite.prepare(
		'SELECT id, kind, path, thumb_path AS thumbPath, source_url AS sourceUrl FROM images WHERE log_id = ? ORDER BY id'
	);
	const logCount = sqlite.prepare('SELECT COUNT(*) AS n FROM item_logs WHERE item_id = ? AND user_id = ?');
	const playsOf = sqlite.prepare(
		'SELECT COALESCE(SUM(plays), 0) AS n FROM lastfm_albums WHERE item_id = ? AND user_id = ?'
	);
	const watched = sqlite.prepare(
		`SELECT COUNT(DISTINCT season * ${EPISODE_ORDER} + episode) AS n, MAX(season * ${EPISODE_ORDER} + episode) AS furthest
		 FROM episode_watches WHERE item_id = ? AND user_id = ? AND season > 0`
	);
	// Live check-ins only: one whose time is up is about to be marked watched, so it isn't "now" any more
	const live = sqlite.prepare(
		`SELECT season, episode, episode_title AS episodeTitle, ends_at AS endsAt, paused_at AS pausedAt,
			duration_ms AS durationMs
		 FROM checkins WHERE item_id = ? AND user_id = ? AND ended_at IS NULL AND (paused_at IS NOT NULL OR ends_at > ?)`
	);
	const out: HouseholdProgress[] = [];
	for (const p of people) {
		const logs = (
			logsOf.all(item.id, p.userId) as (Omit<
				HouseholdLog,
				'custom' | 'episodes' | 'external' | 'images' | 'sealed'
			> & {
				custom: string;
				ep: string;
				fmPlays: number | null;
				secret: number;
			})[]
		).map(({ custom, ep, fmPlays, secret, ...l }) => ({
			...l,
			...(p.sealed ? { rating: null, notes: null } : {}),
			// Everyone here is someone else, and what they paid is theirs alone
			custom: p.sealed ? {} : withoutPrivate(parseObject(custom)),
			images: p.sealed ? [] : (photosOf.all(l.id) as LogPhoto[]),
			episodes: parseLogEpisodes(ep),
			external: fmPlays ? { lastfm: { plays: fmPlays } } : null,
			sealed: !!(p.sealed && secret)
		}));
		const w = watched.get(item.id, p.userId) as { n: number; furthest: number | null };
		const watching = (live.get(item.id, p.userId, now) as HouseholdWatching | undefined) ?? null;
		const plays = (playsOf.get(item.id, p.userId) as { n: number }).n;
		const tracked = !!(p.status || p.rating !== null || p.favorite || logs.length || w.n || watching);
		if (!tracked && !all) continue;
		out.push({
			...p,
			owner: !!p.owner,
			// Masked after `tracked` is worked out, so someone sealed still counts as having it
			...(p.sealed ? { status: null, rating: null } : {}),
			favorite: !p.sealed && !!p.favorite,
			sealed: !!p.sealed,
			rated: p.rating !== null,
			tracked,
			plays,
			logs,
			logCount: (logCount.get(item.id, p.userId) as { n: number }).n,
			episodesWatched: w.n,
			furthest:
				w.furthest === null
					? null
					: { season: Math.floor(w.furthest / EPISODE_ORDER), episode: w.furthest % EPISODE_ORDER },
			watching
		});
	}
	return out;
}
