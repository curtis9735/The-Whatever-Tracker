import { error } from '@sveltejs/kit';
import { rawDb } from '../db';
import { reindexItem } from '../search/local';
import { listAccess, requireAccess } from './access';
import { refreshAverageRating, refreshLastLogged } from './items';
import { parseObject } from '../json';
import { normTitle } from '$lib/import/sheet';
import { imageSrc, type ImageRef } from '$lib/images';

/*
 * Merging duplicates in a list. Only the list's owner can: it removes an item for everyone the list is
 * shared with, and moves their progress onto the one that stays.
 */

// --- Finding duplicates ----------------------------------------------------------------------------

export interface DuplicateItem {
	id: number;
	title: string;
	subtitle: string | null;
	status: string | null;
	rating: number | null;
	favorite: boolean;
	logs: number;
	photos: number;
	createdAt: number;
	cover: ImageRef | null;
}

interface Row {
	id: number;
	title: string;
	provider: string | null;
	provider_kind: string | null;
	provider_id: string | null;
}

const linkOf = (r: Row) =>
	r.provider && r.provider_kind && r.provider_id ? `${r.provider}:${r.provider_kind}:${r.provider_id}` : null;

/** Two items linked to different entries (Dune 1984 and Dune 2021) are different things, not duplicates */
function sameThing(a: Row, b: Row) {
	const x = linkOf(a);
	const y = linkOf(b);
	return !x || !y || x === y;
}

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Groups of two or more items in a list with the same name (ignoring case, punctuation and accents),
 * minus pairs linked to different provider entries and pairs the owner dismissed. Every pair inside a
 * group is a valid duplicate: an item joins the first group it fits with all of, so a group never
 * proposes merging two things the rules above keep apart. Items come ordered by id.
 */
export function findDuplicateGroups(userId: number, categoryId: number): DuplicateItem[][] {
	requireAccess(listAccess(userId, categoryId), 'owner', 'Category not found');
	const sqlite = rawDb();
	const rows = sqlite
		.prepare(
			'SELECT id, title, provider, provider_kind, provider_id FROM items WHERE category_id = ? ORDER BY id'
		)
		.all(categoryId) as Row[];
	const dismissed = new Set(
		(
			sqlite
				.prepare('SELECT item_id_a AS a, item_id_b AS b FROM dismissed_duplicates WHERE category_id = ?')
				.all(categoryId) as { a: number; b: number }[]
		).map((d) => pairKey(d.a, d.b))
	);

	const byName = new Map<string, Row[]>();
	for (const r of rows) {
		const key = normTitle(r.title);
		if (!key) continue; // a title of only symbols says nothing about what it is
		byName.set(key, [...(byName.get(key) ?? []), r]);
	}

	const groups: Row[][] = [];
	for (const same of byName.values()) {
		if (same.length < 2) continue;
		const here: Row[][] = [];
		for (const r of same) {
			const group = here.find((g) => g.every((m) => sameThing(m, r) && !dismissed.has(pairKey(m.id, r.id))));
			if (group) group.push(r);
			else here.push([r]);
		}
		groups.push(...here.filter((g) => g.length > 1));
	}
	if (!groups.length) return [];

	const ids = groups.flat().map((r) => r.id);
	const detail = new Map<number, DuplicateItem>();
	const stmt = sqlite.prepare(
		`SELECT i.id, i.title, i.subtitle, i.status, i.rating, i.favorite, i.created_at AS createdAt,
			(SELECT COUNT(*) FROM item_logs l WHERE l.item_id = i.id) AS logs,
			(SELECT COUNT(*) FROM images m WHERE m.item_id = i.id
				OR m.log_id IN (SELECT id FROM item_logs WHERE item_id = i.id)) AS photos,
			im.kind AS imgKind, im.path AS imgPath, im.thumb_path AS imgThumb, im.source_url AS imgSource
		 FROM items i LEFT JOIN images im ON im.id = i.cover_image_id
		 WHERE i.id IN (${ids.map(() => '?').join(',')})`
	);
	for (const r of stmt.all(...ids) as (Omit<DuplicateItem, 'cover' | 'favorite'> & {
		favorite: number;
		imgKind: ImageRef['kind'] | null;
		imgPath: string | null;
		imgThumb: string | null;
		imgSource: string | null;
	})[]) {
		const { imgKind, imgPath, imgThumb, imgSource, ...rest } = r;
		detail.set(r.id, {
			...rest,
			favorite: !!r.favorite,
			cover: imgKind ? { kind: imgKind, path: imgPath, thumbPath: imgThumb, sourceUrl: imgSource } : null
		});
	}
	// The one most likely to be kept first: more logs, then the older one
	return groups.map((g) =>
		g
			.map((r) => detail.get(r.id)!)
			.sort((a, b) => b.logs - a.logs || a.createdAt - b.createdAt || a.id - b.id)
	);
}

/** "Not duplicates": every pair among these items stops being offered. Owner only. */
export function dismissDuplicates(userId: number, categoryId: number, itemIds: number[]) {
	requireAccess(listAccess(userId, categoryId), 'owner', 'Category not found');
	const ids = [...new Set(itemIds)];
	const sqlite = rawDb();
	const inList = sqlite.prepare('SELECT 1 FROM items WHERE id = ? AND category_id = ?');
	if (ids.length < 2 || ids.some((id) => !inList.get(id, categoryId)))
		error(400, 'Pick items from this list.');
	const insert = sqlite.prepare(
		'INSERT OR IGNORE INTO dismissed_duplicates (category_id, item_id_a, item_id_b) VALUES (?, ?, ?)'
	);
	sqlite.transaction(() => {
		for (const a of ids) for (const b of ids) if (a < b) insert.run(categoryId, a, b);
	})();
}

// --- Merging ---------------------------------------------------------------------------------------

export interface MergeSummary {
	logs: number;
	photos: number;
	tags: number;
	episodes: number;
	checkins: number;
	releases: number;
	/** Other people's progress that moved over or was combined */
	people: number;
}

export const emptySummary = (): MergeSummary => ({
	logs: 0,
	photos: 0,
	tags: 0,
	episodes: 0,
	checkins: 0,
	releases: 0,
	people: 0
});

interface ItemRow {
	id: number;
	user_id: number;
	category_id: number;
	title: string;
	subtitle: string | null;
	description: string | null;
	status: string | null;
	rating: number | null;
	favorite: number;
	barcode: string | null;
	notes: string | null;
	cover_image_id: number | null;
	provider: string | null;
	provider_kind: string | null;
	provider_id: string | null;
	external_url: string | null;
	metadata: string | null;
	custom: string;
}

const blank = (v: unknown) =>
	v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const orElse = <T>(keep: T | null, drop: T | null) => (blank(keep) ? drop : keep);

/** Both people's notes when they differ (theirs first), so nothing written is lost */
function joinNotes(keep: string | null, drop: string | null) {
	if (blank(keep)) return blank(drop) ? keep : drop;
	if (blank(drop) || keep!.trim() === drop!.trim()) return keep;
	return `${keep}\n\n${drop}`;
}

/**
 * Folds `dropId` into `keepId` (two items of the same list) and deletes it. The kept item's own details
 * win; blank ones are filled from the dropped one. Everything attached to the dropped item moves over:
 * logs (with their photos and episodes), photos, tags, episode plays, check-ins, Last.fm link, and every
 * person's own progress (status, rating, favorite, notes). Runs as one transaction; only the owner of
 * the list may merge.
 */
export function mergeItems(userId: number, keepId: number, dropId: number): MergeSummary {
	const summary = mergeRows(userId, keepId, dropId);
	reindexItem(dropId); // gone: leaves the search index
	reindexItem(keepId);
	return summary;
}

/** The database half of mergeItems (synchronous, no search reindex), so mergeGroup can run several in one transaction */
function mergeRows(userId: number, keepId: number, dropId: number): MergeSummary {
	const sqlite = rawDb();
	const get = sqlite.prepare('SELECT * FROM items WHERE id = ?');
	const keep = get.get(keepId) as ItemRow | undefined;
	const drop = get.get(dropId) as ItemRow | undefined;
	if (!keep || !drop) error(404, 'Item not found');
	requireAccess(listAccess(userId, keep.category_id), 'owner', 'Item not found');
	if (keepId === dropId) error(400, 'Pick two different items to merge.');
	if (keep.category_id !== drop.category_id) error(400, 'Only items in the same list can be merged.');

	const summary = emptySummary();
	sqlite.transaction(() => {
		// Photos: the item's own, plus the ones on logs that are about to move
		summary.photos = (
			sqlite
				.prepare(
					`SELECT COUNT(*) AS n FROM images WHERE item_id = ?
					 OR log_id IN (SELECT id FROM item_logs WHERE item_id = ?)`
				)
				.get(dropId, dropId) as { n: number }
		).n;
		summary.logs = sqlite
			.prepare('UPDATE item_logs SET item_id = ? WHERE item_id = ?')
			.run(keepId, dropId).changes;
		// (A log's person, source and source key don't change, so logs_source_key_idx can't be hit.)
		sqlite.prepare('UPDATE images SET item_id = ? WHERE item_id = ?').run(keepId, dropId);

		summary.tags = sqlite
			.prepare(
				'INSERT OR IGNORE INTO item_tags (item_id, tag_id) SELECT ?, tag_id FROM item_tags WHERE item_id = ?'
			)
			.run(keepId, dropId).changes;

		// Plays without a log that the kept item already has aren't counted twice: undated ones, and imported
		// ones of the same date (another date is another viewing). Plays with a log move with it.
		sqlite
			.prepare(
				`DELETE FROM episode_watches WHERE item_id = @drop AND log_id IS NULL AND EXISTS (
					SELECT 1 FROM episode_watches k LEFT JOIN item_logs l ON l.id = k.log_id
					WHERE k.item_id = @keep AND k.user_id = episode_watches.user_id
						AND k.season = episode_watches.season AND k.episode = episode_watches.episode
						AND (episode_watches.watched_at IS NULL
							OR COALESCE(l.date, k.watched_at) = episode_watches.watched_at))`
			)
			.run({ keep: keepId, drop: dropId });
		summary.episodes = sqlite
			.prepare('UPDATE episode_watches SET item_id = ? WHERE item_id = ?')
			.run(keepId, dropId).changes;

		summary.checkins = sqlite
			.prepare('UPDATE checkins SET item_id = ? WHERE item_id = ?')
			.run(keepId, dropId).changes;
		// Plex events and Last.fm scrobbles hang off people and albums, not items; the album's link follows
		sqlite.prepare('UPDATE lastfm_albums SET item_id = ? WHERE item_id = ?').run(keepId, dropId);
		// Game nights (their logs moved above)
		sqlite.prepare('UPDATE plays SET item_id = ? WHERE item_id = ?').run(keepId, dropId);

		// Air dates come from the provider link: the kept item's own stay; otherwise it takes the dropped
		// item's along with the link below
		const keepHasReleases = sqlite.prepare('SELECT 1 FROM releases WHERE item_id = ?').get(keepId);
		if (keepHasReleases || (keep.provider && keep.provider_id)) {
			sqlite.prepare('DELETE FROM releases WHERE item_id = ?').run(dropId);
		} else {
			summary.releases = sqlite
				.prepare('UPDATE releases SET item_id = ? WHERE item_id = ?')
				.run(keepId, dropId).changes;
		}

		// Everyone else's own progress
		const people = new Set<number>();
		const theirs = sqlite.prepare('SELECT * FROM item_progress WHERE item_id = ?').all(dropId) as {
			user_id: number;
			status: string | null;
			rating: number | null;
			favorite: number;
			notes: string | null;
			updated_at: number;
		}[];
		for (const p of theirs) {
			people.add(p.user_id);
			const mine = sqlite
				.prepare('SELECT * FROM item_progress WHERE item_id = ? AND user_id = ?')
				.get(keepId, p.user_id) as typeof p | undefined;
			if (!mine) {
				sqlite
					.prepare('UPDATE item_progress SET item_id = ? WHERE item_id = ? AND user_id = ?')
					.run(keepId, dropId, p.user_id);
				continue;
			}
			sqlite
				.prepare(
					'UPDATE item_progress SET status = ?, rating = ?, favorite = ?, notes = ?, updated_at = ? WHERE item_id = ? AND user_id = ?'
				)
				.run(
					orElse(mine.status, p.status),
					orElse(mine.rating, p.rating),
					mine.favorite || p.favorite ? 1 : 0,
					joinNotes(mine.notes, p.notes),
					Math.max(mine.updated_at, p.updated_at),
					keepId,
					p.user_id
				);
		}
		summary.people = people.size;

		// "Show without rating" choices follow (sealed.ts)
		sqlite
			.prepare(
				'INSERT OR IGNORE INTO item_unseals (item_id, user_id) SELECT ?, user_id FROM item_unseals WHERE item_id = ?'
			)
			.run(keepId, dropId);

		// Delete the dropped item before the kept one takes its provider link (one item per link and owner).
		// Everything worth keeping has moved; what's left (progress rows, dismissals) goes with it.
		sqlite.prepare('DELETE FROM items WHERE id = ?').run(dropId);

		const custom = { ...parseObject(keep.custom) };
		for (const [k, v] of Object.entries(parseObject(drop.custom))) if (blank(custom[k])) custom[k] = v;
		const linked = !!(keep.provider && keep.provider_kind && keep.provider_id);
		sqlite
			.prepare(
				`UPDATE items SET subtitle = @subtitle, description = @description, status = @status, rating = @rating,
					favorite = @favorite, barcode = @barcode, notes = @notes, cover_image_id = @cover,
					provider = @provider, provider_kind = @providerKind, provider_id = @providerId,
					external_url = @externalUrl, metadata = @metadata, custom = @custom, updated_at = @now
				 WHERE id = @id`
			)
			.run({
				id: keepId,
				subtitle: orElse(keep.subtitle, drop.subtitle),
				description: orElse(keep.description, drop.description),
				status: orElse(keep.status, drop.status),
				rating: orElse(keep.rating, drop.rating),
				favorite: keep.favorite || drop.favorite ? 1 : 0,
				barcode: orElse(keep.barcode, drop.barcode),
				notes: joinNotes(keep.notes, drop.notes),
				cover: orElse(keep.cover_image_id, drop.cover_image_id),
				provider: linked ? keep.provider : drop.provider,
				providerKind: linked ? keep.provider_kind : drop.provider_kind,
				providerId: linked ? keep.provider_id : drop.provider_id,
				externalUrl: orElse(keep.external_url, drop.external_url),
				metadata: orElse(keep.metadata, drop.metadata),
				custom: JSON.stringify(custom),
				now: Date.now()
			});

		// "Last logged" is each person's latest log date: the logs they had on both items are one pile now
		const loggers = sqlite
			.prepare('SELECT DISTINCT user_id AS u FROM item_logs WHERE item_id = ?')
			.all(keepId) as { u: number }[];
		const everyone = new Set<number>([keep.user_id, ...people, ...loggers.map((l) => l.u)]);
		for (const p of sqlite
			.prepare('SELECT user_id AS u FROM item_progress WHERE item_id = ?')
			.all(keepId) as {
			u: number;
		}[])
			everyone.add(p.u);
		// …and so is each person's rating, the average of their rated logs (the logs they had on both items now count together)
		for (const u of everyone) {
			refreshLastLogged(keepId, u);
			refreshAverageRating(keepId, u);
		}
	})();

	return summary;
}

/** Merges each of `dropIds` into `keepId`, all or none. Returns the combined summary. */
export function mergeGroup(userId: number, keepId: number, dropIds: number[]): MergeSummary {
	const total = emptySummary();
	const drops = [...new Set(dropIds)].filter((id) => id !== keepId);
	if (!drops.length) error(400, 'Pick two different items to merge.');
	rawDb().transaction(() => {
		for (const id of drops) {
			const s = mergeRows(userId, keepId, id);
			for (const k of Object.keys(total) as (keyof MergeSummary)[]) total[k] += s[k];
		}
	})();
	// The search index follows once everything is saved
	for (const id of drops) reindexItem(id);
	reindexItem(keepId);
	return total;
}

/** What moved, in plain language, e.g. "moved 3 logs, 2 photos and 1 tag" */
export function describeMerge(s: MergeSummary): string {
	const n = (c: number, one: string, many = `${one}s`) => (c ? `${c} ${c === 1 ? one : many}` : null);
	const parts = [
		n(s.logs, 'log'),
		n(s.photos, 'photo'),
		n(s.tags, 'tag'),
		n(s.episodes, 'episode play', 'episode plays'),
		n(s.checkins, 'check-in'),
		n(s.people, 'person’s progress', 'people’s progress')
	].filter((p): p is string => !!p);
	if (!parts.length) return 'there was nothing else to move over';
	return `moved ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`}`;
}

export interface MergeCandidate {
	id: number;
	title: string;
	subtitle: string | null;
	logs: number;
	/** Has the same name as the item being merged */
	sameName: boolean;
	/** The owner's own rating (only the owner merges) */
	rating: number | null;
	imageUrl: string | null;
}

/**
 * Other items in the same list to merge `itemId` with: with no search text, those with the same name;
 * with some, those whose title or subtitle contains it (same-name ones first). Owner only.
 */
export function mergeCandidates(userId: number, itemId: number, q: string): MergeCandidate[] {
	const sqlite = rawDb();
	const item = sqlite.prepare('SELECT title, category_id AS cat FROM items WHERE id = ?').get(itemId) as
		{ title: string; cat: number } | undefined;
	if (!item) error(404, 'Item not found');
	requireAccess(listAccess(userId, item.cat), 'owner', 'Item not found');
	const want = normTitle(item.title);
	const text = q.trim().toLowerCase();
	const rows = sqlite
		.prepare(
			`SELECT i.id, i.title, i.subtitle, i.rating, (SELECT COUNT(*) FROM item_logs l WHERE l.item_id = i.id) AS logs,
				im.kind, im.path, im.thumb_path AS thumbPath, im.source_url AS sourceUrl
			 FROM items i LEFT JOIN images im ON im.id = i.cover_image_id WHERE i.category_id = @cat AND i.id != @id
			 ORDER BY i.title COLLATE NOCASE, i.id`
		)
		.all({ cat: item.cat, id: itemId }) as (Omit<MergeCandidate, 'sameName' | 'imageUrl'> & ImageRef)[];
	return rows
		.map(({ kind, path, thumbPath, sourceUrl, ...r }) => ({
			...r,
			imageUrl: kind ? imageSrc({ kind, path, thumbPath, sourceUrl }) : null,
			sameName: !!want && normTitle(r.title) === want
		}))
		.filter((r) =>
			text
				? r.title.toLowerCase().includes(text) || (r.subtitle ?? '').toLowerCase().includes(text)
				: r.sameName
		)
		.sort((a, b) => Number(b.sameName) - Number(a.sameName))
		.slice(0, 30);
}
