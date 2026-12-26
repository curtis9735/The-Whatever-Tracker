import { rawDb } from '../db';
import { parseStatuses, safeJson } from '../json';
import { ME, mine, PROGRESS_JOIN, SEES_LIST, SHARE_JOIN } from '../services/access';
import { CLOSED_TO_ME, logHasWriting } from '../services/sealed';
import type { LocalSearchHit } from '$lib/types';
import { imageSrc, type ImageRef } from '$lib/images';

/** Turns free text into a safe FTS5 query: every word must match, last-typed words as prefixes. */
export function buildFtsQuery(input: string): string | null {
	const tokens = input
		.normalize('NFKC')
		.split(/[\s\p{P}\p{S}]+/u)
		.map((t) => t.trim())
		.filter(Boolean)
		.slice(0, 8);
	if (!tokens.length) return null;
	return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');
}

function valuesToText(obj: unknown): string {
	if (!obj || typeof obj !== 'object') return '';
	return Object.values(obj as Record<string, unknown>)
		.flatMap((v) => (Array.isArray(v) ? v : [v]))
		.filter((v) => typeof v === 'string' || typeof v === 'number')
		.join(' ');
}

/**
 * The text one item is found by (title, description, tags, custom fields, log notes...). With
 * `onlyWritingOf`, other people's log notes and custom fields are left out (their places stay).
 */
function searchDocument(itemId: number, onlyWritingOf?: number) {
	const sqlite = rawDb();
	const item = sqlite
		.prepare('SELECT id, title, subtitle, description, custom, barcode, metadata FROM items WHERE id = ?')
		.get(itemId) as
		| {
				id: number;
				title: string;
				subtitle: string | null;
				description: string | null;
				custom: string;
				barcode: string | null;
				metadata: string | null;
		  }
		| undefined;
	if (!item) return null;

	const tagNames = (
		sqlite
			.prepare('SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ?')
			.all(itemId) as { name: string }[]
	).map((r) => r.name);
	const logs = sqlite
		.prepare('SELECT user_id AS userId, notes, location, custom FROM item_logs WHERE item_id = ?')
		.all(itemId) as { userId: number; notes: string | null; location: string | null; custom: string }[];

	let genres = '';
	const meta = safeJson<{ genres?: unknown } | null>(item.metadata, null);
	if (meta && Array.isArray(meta.genres)) genres = meta.genres.join(' ');

	const body = [
		item.description,
		item.barcode,
		genres,
		tagNames.join(' '),
		valuesToText(safeJson(item.custom, null)),
		...logs.map((l) =>
			(onlyWritingOf === undefined || l.userId === onlyWritingOf
				? [l.notes, l.location, valuesToText(safeJson(l.custom, null))]
				: [l.location]
			)
				.filter(Boolean)
				.join(' ')
		)
	]
		.filter(Boolean)
		.join('\n');

	return { title: item.title, subtitle: item.subtitle ?? '', body };
}

/** Rebuilds the search document for one item */
export function reindexItem(itemId: number) {
	const sqlite = rawDb();
	const doc = searchDocument(itemId);
	sqlite.prepare('DELETE FROM items_fts WHERE rowid = ?').run(itemId);
	if (!doc) return;
	sqlite
		.prepare('INSERT INTO items_fts (rowid, title, subtitle, body) VALUES (?, ?, ?, ?)')
		.run(itemId, doc.title, doc.subtitle, doc.body);
}

/**
 * Whether the item still matches without the writing sealed from the viewer (sealed.ts): the document
 * they may search is put in a one-row scratch index with the same tokenizer as items_fts.
 */
function matchesOpenText(userId: number, itemId: number, query: string) {
	const sqlite = rawDb();
	sqlite.exec(
		`CREATE VIRTUAL TABLE IF NOT EXISTS temp.open_fts USING fts5(title, subtitle, body,
			tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`
	);
	sqlite.prepare('DELETE FROM temp.open_fts').run();
	const doc = searchDocument(itemId, userId);
	if (!doc) return false;
	sqlite
		.prepare('INSERT INTO temp.open_fts (title, subtitle, body) VALUES (?, ?, ?)')
		.run(doc.title, doc.subtitle, doc.body);
	return !!sqlite.prepare('SELECT 1 FROM temp.open_fts WHERE open_fts MATCH ?').get(query);
}

interface HitRow {
	id: number;
	title: string;
	subtitle: string | null;
	status: string | null;
	rating: number | null;
	category_name: string;
	category_icon: string;
	category_slug: string;
	statuses: string;
	img_kind: ImageRef['kind'] | null;
	img_path: string | null;
	img_thumb: string | null;
	img_source: string | null;
}

// Hits come from every list the viewer can see, with their own status and rating. A shared list's
// slug is how they reach it: slug@owner. Queries bind the viewer's id first (see access.ts).
const HIT_COLUMNS = `
	i.id, i.title, i.subtitle, ${mine('status')} AS status, ${mine('rating')} AS rating,
	c.name AS category_name, c.icon AS category_icon,
	IIF(c.user_id = me.id, c.slug, c.slug || '@' || u.username) AS category_slug,
	c.statuses,
	im.kind AS img_kind, im.path AS img_path, im.thumb_path AS img_thumb, im.source_url AS img_source`;

/** The rest of HIT_COLUMNS' joins, once items `i` and their lists `c` (with SHARE_JOIN) are in */
const HIT_JOINS = `
	JOIN users u ON u.id = c.user_id
	${PROGRESS_JOIN}
	LEFT JOIN images im ON im.id = i.cover_image_id`;

/**
 * Items on the lists the viewer can see, found list by list so the owner's indexes on items are used
 * (an item's owner is its list's owner). Use with `WHERE ${VISIBLE} AND i.category_id = c.id AND …`.
 */
const VISIBLE_ITEMS = `${ME} CROSS JOIN categories c ${SHARE_JOIN} CROSS JOIN items i`;
const VISIBLE = `${SEES_LIST} AND i.user_id = c.user_id`;

function toHit(r: HitRow): LocalSearchHit {
	const statusLabel = parseStatuses(r.statuses).find((s) => s.key === r.status)?.label ?? r.status;
	return {
		id: r.id,
		title: r.title,
		subtitle: r.subtitle,
		categoryName: r.category_name,
		categoryIcon: r.category_icon,
		categorySlug: r.category_slug,
		status: statusLabel,
		rating: r.rating,
		imageUrl: r.img_kind
			? imageSrc({ kind: r.img_kind, path: r.img_path, thumbPath: r.img_thumb, sourceUrl: r.img_source })
			: null
	};
}

export function searchLocal(userId: number, q: string, limit = 20): LocalSearchHit[] {
	const query = buildFtsQuery(q);
	if (!query) return [];
	// `sealed`: the index also holds someone else's writing on this item that the viewer may not see yet
	const stmt = rawDb().prepare(
		`SELECT ${HIT_COLUMNS},
			(${CLOSED_TO_ME} AND EXISTS (SELECT 1 FROM item_logs sl
				WHERE sl.item_id = i.id AND sl.user_id != me.id AND ${logHasWriting('sl')})) AS sealed
		 FROM ${ME} CROSS JOIN items_fts f
		 JOIN items i ON i.id = f.rowid
		 JOIN categories c ON c.id = i.category_id
		 ${SHARE_JOIN}
		 ${HIT_JOINS}
		 WHERE items_fts MATCH ? AND ${SEES_LIST}
		 ORDER BY bm25(items_fts, 10.0, 4.0, 1.0)
		 LIMIT ? OFFSET ?`
	);
	const out: HitRow[] = [];
	// A batch at a time, as hits that only matched sealed writing are dropped
	for (let offset = 0; out.length < limit; offset += limit) {
		const rows = stmt.all(userId, query, limit, offset) as (HitRow & { sealed: number })[];
		out.push(...rows.filter((r) => !r.sealed || matchesOpenText(userId, r.id, query)));
		if (rows.length < limit) break;
	}
	return out.slice(0, limit).map(toHit);
}

/** Items with this barcode on lists the viewer can see, their own first */
export function findByBarcode(userId: number, code: string): LocalSearchHit[] {
	const rows = rawDb()
		.prepare(
			`SELECT ${HIT_COLUMNS}
			 FROM ${VISIBLE_ITEMS}
			 ${HIT_JOINS}
			 -- The unary + looks the items up by barcode rather than by list
			 WHERE ${VISIBLE} AND +i.category_id = c.id AND i.barcode = ?
			 ORDER BY i.user_id != me.id, i.id
			 LIMIT 10`
		)
		.all(userId, code) as HitRow[];
	return rows.map(toHit);
}

/**
 * Which provider results are already on a list the viewer can see (their own first):
 * returns "provider:kind:id" → item id.
 */
export function libraryMatches(
	userId: number,
	refs: { provider: string; kind: string; id: string }[]
): Record<string, number> {
	if (!refs.length) return {};
	const sqlite = rawDb();
	const stmt = sqlite.prepare(
		`SELECT i.id FROM ${VISIBLE_ITEMS}
		 WHERE ${VISIBLE} AND i.category_id = c.id
			AND i.provider = ? AND i.provider_kind = ? AND i.provider_id = ?
		 ORDER BY i.user_id != me.id, i.id LIMIT 1`
	);
	const out: Record<string, number> = {};
	for (const r of refs) {
		const row = stmt.get(userId, r.provider, r.kind, r.id) as { id: number } | undefined;
		if (row) out[`${r.provider}:${r.kind}:${r.id}`] = row.id;
	}
	return out;
}
