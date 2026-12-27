import { rawDb } from '../../db';
import { parseKinds, parseObject } from '../../json';
import { ME, MINE_UPDATED, mine, PROGRESS_JOIN, seesList } from '../access';
import type { Image } from '../../db/schema';
import type { StatusDef } from '$lib/types';
import { EPISODE_ORDER, ownersProgressFields, PROGRESS_KEYS } from '$lib/episodes';

// --- Lists ----------------------------------------------------------------------------

/**
 * SQL for a card's TV progress: the furthest episode `userId` (an SQL expression) has watched of the
 * show `i`, when it is linked to TMDB (Specials don't count). Read it back with applyFurthest.
 */
export const furthestEpisodeSql = (userId: string) =>
	`CASE WHEN i.provider = 'tmdb' AND i.provider_kind = 'tv' THEN
		(SELECT w.season * ${EPISODE_ORDER} + w.episode FROM episode_watches w
		 WHERE w.item_id = i.id AND w.user_id = ${userId} AND w.season > 0
		 ORDER BY w.season DESC, w.episode DESC LIMIT 1)
	END`;

/** Watched episodes are a show's progress: they replace whatever was typed into its fields */
export function applyFurthest(custom: Record<string, unknown>, furthest: number | null) {
	if (furthest === null) return;
	custom.current_season = Math.floor(furthest / EPISODE_ORDER);
	custom.current_episode = furthest % EPISODE_ORDER;
}

export interface ListFilters {
	status?: string | null;
	group?: string | null;
	tag?: string | null;
	minRating?: number | null;
	favorite?: boolean;
	q?: string | null;
	field?: { key: string; value: string; multi: boolean } | null;
	sort?: 'recent' | 'logged' | 'rating' | 'title' | 'added' | 'plays';
	page?: number;
	pageSize?: number;
}

/** A list's items with the viewer's own progress (none when the list isn't theirs or shared with them) */
export function listItems(userId: number, categoryId: number, statuses: StatusDef[], f: ListFilters) {
	const where: string[] = ['i.category_id = ?', seesList()];
	const params: unknown[] = [categoryId];
	const status = mine('status');
	const rating = mine('rating');
	const logged = mine('last_logged_at');

	if (f.status) {
		where.push(`${status} = ?`);
		params.push(f.status);
	} else if (f.group) {
		const keys = statuses.filter((s) => s.group === f.group).map((s) => s.key);
		if (!keys.length) return { rows: [], total: 0 };
		where.push(`${status} IN (${keys.map(() => '?').join(',')})`);
		params.push(...keys);
	}
	if (f.tag) {
		where.push(
			'EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.name = ?)'
		);
		params.push(f.tag);
	}
	if (f.minRating !== null && f.minRating !== undefined) {
		where.push(`${rating} >= ?`);
		params.push(f.minRating);
	}
	if (f.favorite) where.push(`${mine('favorite')} = 1`);
	if (f.q) {
		where.push('(i.title LIKE ? OR i.subtitle LIKE ?)');
		params.push(`%${f.q}%`, `%${f.q}%`);
	}
	if (f.field && /^[a-z0-9_]+$/.test(f.field.key)) {
		const pathExpr = `'$.${f.field.key}'`;
		if (f.field.multi) {
			where.push(`EXISTS (SELECT 1 FROM json_each(i.custom, ${pathExpr}) j WHERE j.value = ?)`);
		} else {
			where.push(`json_extract(i.custom, ${pathExpr}) = ?`);
		}
		params.push(f.field.value);
	}

	const order = {
		recent: `${MINE_UPDATED} DESC`,
		logged: `${logged} IS NULL, ${logged} DESC, ${MINE_UPDATED} DESC`,
		rating: `${rating} IS NULL, ${rating} DESC, i.title COLLATE NOCASE`,
		title: 'i.title COLLATE NOCASE ASC',
		added: 'i.created_at DESC',
		// last.fm plays of the viewer's own, most first
		plays: `(SELECT COALESCE(SUM(a.plays), 0) FROM lastfm_albums a WHERE a.item_id = i.id AND a.user_id = me.id) DESC, i.title COLLATE NOCASE`
	}[f.sort ?? 'recent'];

	const pageSize = f.pageSize ?? 60;
	const page = Math.max(1, f.page ?? 1);
	const sqlite = rawDb();
	const from = `FROM ${ME} CROSS JOIN items i JOIN categories c ON c.id = i.category_id ${PROGRESS_JOIN}`;
	const total = (
		sqlite.prepare(`SELECT COUNT(*) AS n ${from} WHERE ${where.join(' AND ')}`).get(userId, ...params) as {
			n: number;
		}
	).n;
	const rows = sqlite
		.prepare(
			`SELECT i.id, i.title, i.subtitle, ${status} AS status, ${rating} AS rating, i.user_id = me.id AS mine, i.provider, i.provider_kind AS providerKind,
				${mine('favorite')} AS favorite, i.custom, ${logged} AS last_logged_at,
				im.kind AS img_kind, im.path AS img_path, im.thumb_path AS img_thumb, im.source_url AS img_source,
				(SELECT COUNT(*) FROM item_logs l WHERE l.item_id = i.id AND l.user_id = me.id) AS log_count,
				-- Shows linked to TMDB: the furthest episode the viewer has watched is their progress
				${furthestEpisodeSql('me.id')} AS furthest
			 ${from} LEFT JOIN images im ON im.id = i.cover_image_id
			 WHERE ${where.join(' AND ')}
			 ORDER BY ${order}
			 LIMIT ? OFFSET ?`
		)
		.all(userId, ...params, pageSize, (page - 1) * pageSize) as ListRow[];
	const kinds = rawDb().prepare('SELECT provider_kinds AS k FROM categories WHERE id = ?').get(categoryId) as
		{ k: string } | undefined;
	const listKinds = parseKinds(kinds?.k);
	return { rows: rows.map((r) => mapListRow(r, listKinds)), total };
}

/** How many of a list's items the viewer has in each status ('' for none) */
export function statusCounts(userId: number, categoryId: number): Record<string, number> {
	const rows = rawDb()
		.prepare(
			`SELECT ${mine('status')} AS status, COUNT(*) AS n FROM ${ME} CROSS JOIN items i
			 JOIN categories c ON c.id = i.category_id ${PROGRESS_JOIN}
			 WHERE i.category_id = ? AND ${seesList()} GROUP BY 1`
		)
		.all(userId, categoryId) as { status: string | null; n: number }[];
	return Object.fromEntries(rows.map((c) => [c.status ?? '', c.n]));
}

interface ListRow {
	id: number;
	title: string;
	subtitle: string | null;
	status: string | null;
	rating: number | null;
	favorite: number;
	custom: string;
	last_logged_at: string | null;
	img_kind: Image['kind'] | null;
	img_path: string | null;
	img_thumb: string | null;
	img_source: string | null;
	log_count: number;
	furthest: number | null;
	mine: number;
	provider: string | null;
	providerKind: string | null;
}

function mapListRow(r: ListRow, listKinds: string[]) {
	const custom = parseObject(r.custom);
	// A show's saved current season/episode is the owner's progress, not the viewer's
	if (!r.mine && ownersProgressFields(r, listKinds)) for (const k of PROGRESS_KEYS) delete custom[k];
	applyFurthest(custom, r.furthest);
	return {
		id: r.id,
		title: r.title,
		subtitle: r.subtitle,
		status: r.status,
		rating: r.rating,
		favorite: !!r.favorite,
		custom,
		lastLoggedAt: r.last_logged_at,
		logCount: r.log_count,
		image: r.img_kind
			? { kind: r.img_kind, path: r.img_path, thumbPath: r.img_thumb, sourceUrl: r.img_source }
			: null
	};
}

export type ListItem = ReturnType<typeof mapListRow>;
