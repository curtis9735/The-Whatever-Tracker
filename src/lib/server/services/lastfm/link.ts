import { rawDb } from '../../db';
import { parseStatuses } from '../../json';
import type { Scrobble } from '../../providers/lastfm';
import {
	albumKey,
	buildAlbumIndex,
	findAlbumItem,
	indexAdd,
	lastfmAlbumId,
	type AlbumIndex
} from '../../album-match';
import { reindexItem } from '../../search/local';
import {
	accountRow,
	resolveList,
	type ListAccount,
	canEdit,
	doneKeyOf,
	ALBUM_COLS,
	type AlbumRow,
	type ListCtx,
	type RunCache,
	type Work
} from './shared';

export function recountAlbums(ids: Iterable<number>) {
	const sqlite = rawDb();
	const count = sqlite.prepare(
		`UPDATE lastfm_albums SET
			plays = (SELECT COUNT(*) FROM lastfm_scrobbles s WHERE s.album_id = lastfm_albums.id),
			first_uts = (SELECT MIN(uts) FROM lastfm_scrobbles s WHERE s.album_id = lastfm_albums.id),
			last_uts = (SELECT MAX(uts) FROM lastfm_scrobbles s WHERE s.album_id = lastfm_albums.id)
		 WHERE id = ?`
	);
	for (const id of ids) count.run(id);
}

/** The statuses rule for one list: the first done status, and which keys are "planned" */
function rulesOf(statusesJson: string) {
	const statuses = parseStatuses(statusesJson);
	return {
		doneKey: doneKeyOf(statuses),
		planned: new Set(statuses.filter((s) => s.group === 'planned').map((s) => s.key))
	};
}

type Statements = ReturnType<typeof prepareLinkStatements>;

function prepareLinkStatements() {
	const sqlite = rawDb();
	return {
		getAlbum: sqlite.prepare(`SELECT ${ALBUM_COLS} FROM lastfm_albums WHERE id = ?`),
		itemExists: sqlite.prepare('SELECT 1 FROM items WHERE id = ? AND category_id = ?'),
		insertItem: sqlite.prepare(
			`INSERT INTO items (user_id, category_id, title, subtitle, provider, provider_kind, provider_id,
				external_url, metadata, created_at, updated_at)
			 VALUES (@owner, @category, @title, @subtitle, 'lastfm', 'album', @pid, @url, @metadata, @at, @at)
			 ON CONFLICT (user_id, provider, provider_kind, provider_id) DO NOTHING RETURNING id`
		),
		byProviderId: sqlite.prepare(
			`SELECT id, category_id AS categoryId FROM items
			 WHERE user_id = ? AND provider = 'lastfm' AND provider_kind = 'album' AND provider_id = ?`
		),
		insertCover: sqlite.prepare(
			`INSERT INTO images (user_id, item_id, kind, source_url, sort_order, created_at)
			 VALUES (?, ?, 'url_link', ?, 0, ?) RETURNING id`
		),
		setCover: sqlite.prepare('UPDATE items SET cover_image_id = ? WHERE id = ?'),
		link: sqlite.prepare(
			'UPDATE lastfm_albums SET item_id = ?, linked_at = ?, created_item = ? WHERE id = ?'
		),
		datesOf: sqlite.prepare(
			'SELECT date, COUNT(*) AS n, MAX(uts) AS last FROM lastfm_scrobbles WHERE album_id = ? GROUP BY date'
		),
		dayOf: sqlite.prepare(
			'SELECT COUNT(*) AS n, MAX(uts) AS last FROM lastfm_scrobbles WHERE album_id = ? AND date = ?'
		),
		upsertLog: sqlite.prepare(
			`INSERT INTO item_logs (item_id, user_id, date, custom, external, source, source_key, created_at)
			 VALUES (?, ?, ?, '{}', ?, 'lastfm', ?, ?)
			 ON CONFLICT (user_id, source, source_key) DO UPDATE SET external = excluded.external, item_id = excluded.item_id`
		),
		itemRow: sqlite.prepare(
			'SELECT user_id AS ownerId, category_id AS categoryId, status, updated_at AS updatedAt FROM items WHERE id = ?'
		),
		progressRow: sqlite.prepare(
			'SELECT status, updated_at AS updatedAt FROM item_progress WHERE item_id = ? AND user_id = ?'
		),
		lastLogged: sqlite.prepare('SELECT MAX(date) AS d FROM item_logs WHERE item_id = ? AND user_id = ?'),
		setOwner: sqlite.prepare('UPDATE items SET status = ?, last_logged_at = ?, updated_at = ? WHERE id = ?'),
		setOther: sqlite.prepare(
			`INSERT INTO item_progress (item_id, user_id, status, last_logged_at, updated_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (item_id, user_id) DO UPDATE SET status = excluded.status,
				last_logged_at = excluded.last_logged_at, updated_at = excluded.updated_at`
		),
		markPromoted: sqlite.prepare('UPDATE lastfm_albums SET promoted = 1, status_before = ? WHERE id = ?')
	};
}

/** The statuses rules per list, read once per list while linking */
function statusRulesCache() {
	const statusRules = new Map<number, ReturnType<typeof rulesOf>>();
	return (categoryId: number) => {
		let r = statusRules.get(categoryId);
		if (!r) {
			const c = rawDb().prepare('SELECT statuses FROM categories WHERE id = ?').get(categoryId) as {
				statuses: string;
			};
			r = rulesOf(c.statuses);
			statusRules.set(categoryId, r);
		}
		return r;
	};
}

/** The list's album index: shared across a tick's pages when there is a run cache, else built on first use */
function albumIndexGetter(ctx: ListCtx, run?: RunCache) {
	let ix: AlbumIndex | null = null;
	return () => {
		if (run) {
			let cached = run.indexes.get(ctx.categoryId);
			if (!cached) run.indexes.set(ctx.categoryId, (cached = buildAlbumIndex(ctx.categoryId)));
			return cached;
		}
		return (ix ??= buildAlbumIndex(ctx.categoryId));
	};
}

/** The item an album belongs in: a match in the list, else a new item. Null when it can't be placed. */
function resolveItem(
	st: Statements,
	userId: number,
	ctx: ListCtx,
	index: () => AlbumIndex,
	a: AlbumRow,
	now: number
): { id: number; created: boolean } | null {
	const pid = lastfmAlbumId(a.artist, a.title);
	const ixs = index();
	let id = findAlbumItem(ixs, a.artist, a.title, pid);
	if (id !== null && !st.itemExists.get(id, ctx.categoryId)) id = null; // the list changed since the index was read
	if (id !== null) return { id, created: false };
	const url = `https://www.last.fm/music/${encodeURIComponent(a.artist)}/${encodeURIComponent(a.title)}`;
	const at = (a.lastUts ?? Math.floor(now / 1000)) * 1000;
	const made = st.insertItem.get({
		owner: ctx.ownerId,
		category: ctx.categoryId,
		title: a.title,
		subtitle: a.artist,
		pid,
		url,
		metadata: JSON.stringify({
			artist: a.artist,
			genres: [],
			facts: [{ label: 'Artist', value: a.artist }],
			url,
			imageUrl: a.imageUrl,
			enriched: false
		}),
		at
	}) as { id: number } | undefined;
	if (made) {
		if (a.imageUrl) {
			const img = st.insertCover.get(ctx.ownerId, made.id, a.imageUrl, now) as { id: number };
			st.setCover.run(img.id, made.id);
		}
		reindexItem(made.id);
		indexAdd(ixs, {
			id: made.id,
			title: a.title,
			subtitle: a.artist,
			metadata: { artist: a.artist },
			provider: 'lastfm',
			providerKind: 'album',
			providerId: pid
		});
		return { id: made.id, created: true };
	}
	// The owner already has this album from last.fm in another list: share it if the person can see that list
	const other = st.byProviderId.get(ctx.ownerId, pid) as { id: number; categoryId: number } | undefined;
	if (other && canEdit(userId, other.categoryId)) return { id: other.id, created: false };
	return null;
}

/** One log per listening day: the given days of the album, or all of them */
function writeDayLogs(
	st: Statements,
	userId: number,
	itemId: number,
	albumId: number,
	days: Set<string> | 'all'
) {
	const upToDate = (date: string, n: number, last: number) =>
		st.upsertLog.run(
			itemId,
			userId,
			date,
			JSON.stringify({ lastfm: { plays: n } }),
			`${albumId}:${date}`,
			last * 1000
		);
	if (days === 'all') {
		for (const d of st.datesOf.all(albumId) as { date: string; n: number; last: number }[])
			upToDate(d.date, d.n, d.last);
	} else {
		for (const date of days) {
			const d = st.dayOf.get(albumId, date) as { n: number; last: number | null };
			if (d.n > 0) upToDate(date, d.n, d.last!);
		}
	}
}

/** The person's own progress on the item: done when it had none or was only planned */
function moveProgress(
	st: Statements,
	userId: number,
	itemId: number,
	albumId: number,
	a: AlbumRow,
	it: { ownerId: number; categoryId: number; status: string | null; updatedAt: number },
	rules: ReturnType<typeof rulesOf>
) {
	const mineOnItem = it.ownerId === userId;
	const prev = mineOnItem
		? { status: it.status, updatedAt: it.updatedAt }
		: ((st.progressRow.get(itemId, userId) as { status: string | null; updatedAt: number } | undefined) ?? {
				status: null,
				updatedAt: 0
			});
	let status = prev.status;
	if (rules.doneKey && (!status || rules.planned.has(status))) status = rules.doneKey;
	if (status !== prev.status && !a.promoted) st.markPromoted.run(prev.status, albumId);
	const updated = Math.max(prev.updatedAt, (a.lastUts ?? 0) * 1000);
	const logged = (st.lastLogged.get(itemId, userId) as { d: string | null }).d;
	if (mineOnItem) st.setOwner.run(status, logged, updated, itemId);
	else st.setOther.run(itemId, userId, status, logged, updated);
}

/**
 * For albums that have plays: find or create their item (once per album, ever), write one log per
 * listening day, and move the person's own progress. All in the caller's transaction.
 */
export function linkAndWrite(userId: number, ctx: ListCtx, work: Work, run?: RunCache) {
	const now = Date.now();
	recountAlbums(work.keys());

	const st = prepareLinkStatements();
	const rulesFor = statusRulesCache();
	const index = albumIndexGetter(ctx, run);

	for (const [albumId, days] of work) {
		let a = st.getAlbum.get(albumId) as AlbumRow | undefined;
		if (!a) continue;
		if (a.itemId === null && a.linkedAt === null) {
			const hit = resolveItem(st, userId, ctx, index, a, now);
			if (hit) {
				st.link.run(hit.id, now, hit.created ? 1 : 0, albumId);
				a = st.getAlbum.get(albumId) as AlbumRow;
			}
		}
		if (a.itemId === null) continue;
		const itemId = a.itemId;

		// An item on a list the person can no longer edit (unshared, or downgraded to view) only keeps the plays
		const it = st.itemRow.get(itemId) as
			{ ownerId: number; categoryId: number; status: string | null; updatedAt: number } | undefined;
		if (!it || !canEdit(userId, it.categoryId)) continue;

		writeDayLogs(st, userId, itemId, albumId, days);
		moveProgress(st, userId, itemId, albumId, a, it, rulesFor(it.categoryId));
	}
}

/**
 * The album row for a play: by album mbid, else by artist + title. `find` only looks (nothing is written);
 * `create` adds the row for an album that has none yet. The caller touches an existing row (`fill`) or
 * keeps a new one only once the play itself was stored, so a play that is already known never leaves
 * an album with no plays behind.
 */
export function albumFinder(userId: number, username: string | null) {
	const sqlite = rawDb();
	const byMbid = sqlite.prepare(
		'SELECT id, mbid, image_url AS imageUrl FROM lastfm_albums WHERE user_id = ? AND mbid = ? LIMIT 1'
	);
	const byKey = sqlite.prepare(
		'SELECT id, mbid, image_url AS imageUrl FROM lastfm_albums WHERE user_id = ? AND key = ?'
	);
	const insert = sqlite.prepare(
		'INSERT INTO lastfm_albums (user_id, username, key, artist, title, mbid, image_url) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id'
	);
	const setImage = sqlite.prepare('UPDATE lastfm_albums SET image_url = ? WHERE id = ?');
	const setMbid = sqlite.prepare('UPDATE lastfm_albums SET mbid = ? WHERE id = ?');
	const setName = sqlite.prepare('UPDATE lastfm_albums SET username = ? WHERE id = ? AND username IS NULL');
	const drop = sqlite.prepare('DELETE FROM lastfm_albums WHERE id = ?');
	type Known = { id: number; mbid: string | null; imageUrl: string | null };
	const seen = new Map<string, Known>();
	const memoKey = (p: Scrobble) => (p.albumMbid ? `m:${p.albumMbid}` : `k:${albumKey(p.artist, p.album)}`);
	return {
		find(p: Scrobble): Known | null {
			const hit = seen.get(memoKey(p));
			if (hit) return hit;
			const m = p.albumMbid ? (byMbid.get(userId, p.albumMbid) as Known | undefined) : undefined;
			const found = m ?? (byKey.get(userId, albumKey(p.artist, p.album)) as Known | undefined);
			if (found) seen.set(memoKey(p), found);
			return found ?? null;
		},
		/** The play was stored: fill in what the row lacks */
		fill(row: Known, p: Scrobble) {
			if (!row.imageUrl && p.imageUrl) {
				setImage.run(p.imageUrl, row.id);
				row.imageUrl = p.imageUrl;
			}
			if (!row.mbid && p.albumMbid) {
				setMbid.run(p.albumMbid, row.id);
				row.mbid = p.albumMbid;
			}
			if (username) setName.run(username, row.id);
		},
		create(p: Scrobble): Known {
			const row: Known = {
				id: (
					insert.get(
						userId,
						username,
						albumKey(p.artist, p.album),
						p.artist,
						p.album,
						p.albumMbid,
						p.imageUrl
					) as {
						id: number;
					}
				).id,
				mbid: p.albumMbid,
				imageUrl: p.imageUrl
			};
			seen.set(memoKey(p), row);
			return row;
		},
		/** The play turned out to be stored already: the row made for it has no plays */
		discard(p: Scrobble, row: Known) {
			drop.run(row.id);
			seen.delete(memoKey(p));
		}
	};
}

/**
 * Albums with plays that have no item yet because there was no list to put them in, or that the person
 * asked to get back: placed now, with logs for every day they were played.
 */
export function relinkPending(
	userId: number,
	run?: RunCache,
	/** Whose list to place them in: the last.fm account's by default */
	account: ListAccount | undefined = accountRow(userId)
): number {
	const a = account;
	if (!a) return 0;
	// Albums without a single play (left by older versions) are not albums
	rawDb()
		.prepare(
			`DELETE FROM lastfm_albums WHERE user_id = ? AND item_id IS NULL
			 AND NOT EXISTS (SELECT 1 FROM lastfm_scrobbles s WHERE s.album_id = lastfm_albums.id)`
		)
		.run(userId);
	const { ctx } = resolveList(a);
	if (!ctx) return 0;
	const rows = rawDb()
		.prepare(
			'SELECT id FROM lastfm_albums WHERE user_id = ? AND item_id IS NULL AND linked_at IS NULL AND plays > 0'
		)
		.all(userId) as { id: number }[];
	if (!rows.length) return 0;
	const work: Work = new Map(rows.map((r) => [r.id, 'all' as const]));
	rawDb().transaction(() => linkAndWrite(userId, ctx, work, run))();
	return rows.length;
}
