import { rawDb } from '../db';
import {
	filterCounts,
	matchesFilter,
	parseCompareFilter,
	parseCompareSort,
	sortCompare,
	summarize,
	type CompareItem,
	type ComparePerson
} from '$lib/compare';
import type { StatusDef } from '$lib/types';
import { listAccess, ME } from './access';
import { sealedFromMe } from './sealed';

/*
 * The Compare view's data: what each person with a shared list rated and how they tagged it. Only
 * rating and status leave here, the same two things the item page already shows the household
 * (never notes, logs or favorites), and neither when sealed from the viewer (sealed.ts).
 */

/** No list is long enough to need paging here, and the view has no pages */
const MAX_ITEMS = 5000;

export interface CompareData {
	people: ComparePerson[];
	items: CompareItem[];
}

/** What the Compare view shows: the people, the rows after the chip and sort, chip counts and the summary */
export function compareView(
	userId: number,
	categoryId: number,
	statuses: StatusDef[],
	params: { q?: string | null; tag?: string | null; show?: string | null; sort?: string | null }
) {
	const data = compareData(userId, categoryId, params);
	if (!data) return null;
	const { people } = data;
	const filter = parseCompareFilter(params.show);
	const sort = parseCompareSort(params.sort, people);
	return {
		people,
		filter,
		sort,
		items: sortCompare(
			data.items.filter((i) => matchesFilter(i, filter, people, statuses)),
			sort,
			people
		),
		counts: filterCounts(data.items, people, statuses),
		summary: summarize(data.items, people)
	};
}

/**
 * Everyone's rating and status for the items of a list, or null when the viewer has no access to it
 * or nobody else has it (there is nothing to compare). The viewer comes first, then the owner, then
 * the rest by name. `q` and `tag` narrow the items the same way they do on the list page.
 */
export function compareData(
	userId: number,
	categoryId: number,
	filters: { q?: string | null; tag?: string | null } = {}
): CompareData | null {
	if (!listAccess(userId, categoryId)) return null;
	const sqlite = rawDb();
	const cat = sqlite
		.prepare('SELECT user_id AS owner, sealed_scores AS sealed FROM categories WHERE id = ?')
		.get(categoryId) as { owner: number; sealed: number } | undefined;
	if (!cat) return null;

	const members = sqlite
		.prepare(
			`SELECT u.id, u.display_name AS name FROM users u
			 WHERE u.id = @owner OR u.id IN (SELECT user_id FROM list_shares WHERE category_id = @list)`
		)
		.all({ owner: cat.owner, list: categoryId }) as { id: number; name: string }[];
	if (members.length < 2) return null;
	const people: ComparePerson[] = members
		.map((m) => ({ id: m.id, name: m.name, you: m.id === userId }))
		.sort(
			(a, b) =>
				Number(b.you) - Number(a.you) ||
				Number(b.id === cat.owner) - Number(a.id === cat.owner) ||
				a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		);

	const where = ['i.category_id = ?'];
	const params: unknown[] = [categoryId];
	if (filters.q) {
		where.push('(i.title LIKE ? OR i.subtitle LIKE ?)');
		params.push(`%${filters.q}%`, `%${filters.q}%`);
	}
	if (filters.tag) {
		where.push(
			'EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.name = ?)'
		);
		params.push(filters.tag);
	}
	const rows = sqlite
		.prepare(
			`SELECT i.id, i.title, i.status, i.rating FROM items i WHERE ${where.join(' AND ')}
			 ORDER BY i.title COLLATE NOCASE LIMIT ${MAX_ITEMS}`
		)
		.all(...params) as { id: number; title: string; status: string | null; rating: number | null }[];

	// Everyone but the owner keeps their progress apart from the item: one query for the whole list
	const progress = sqlite
		.prepare(
			`SELECT p.item_id AS itemId, p.user_id AS userId, p.status, p.rating
			 FROM item_progress p JOIN items i ON i.id = p.item_id
			 WHERE ${where.join(' AND ')} AND p.user_id IN (SELECT user_id FROM list_shares WHERE category_id = ?)`
		)
		.all(...params, categoryId) as {
		itemId: number;
		userId: number;
		status: string | null;
		rating: number | null;
	}[];
	const byItem = new Map<number, Map<number, { status: string | null; rating: number | null }>>();
	for (const p of progress) {
		let m = byItem.get(p.itemId);
		if (!m) byItem.set(p.itemId, (m = new Map()));
		m.set(p.userId, { status: p.status, rating: p.rating });
	}

	// Who is sealed on which item ("itemId:userId"), when the list seals scores at all
	const sealed = new Set<string>(
		cat.sealed
			? (
					sqlite
						.prepare(
							`SELECT i.id AS itemId, w.id AS userId FROM ${ME} CROSS JOIN items i
							 JOIN users w ON w.id IN (${people.map(() => '?').join(',')})
							 WHERE ${where.join(' AND ')} AND ${sealedFromMe('w.id')}`
						)
						.all(userId, ...people.map((p) => p.id), ...params) as { itemId: number; userId: number }[]
				).map((r) => `${r.itemId}:${r.userId}`)
			: []
	);

	const items: CompareItem[] = rows.map((r) => ({
		id: r.id,
		title: r.title,
		entries: people.map((p) => {
			const e =
				p.id === cat.owner
					? { status: r.status, rating: r.rating }
					: (byItem.get(r.id)?.get(p.id) ?? { status: null, rating: null });
			return sealed.has(`${r.id}:${p.id}`)
				? { status: null, rating: null, sealed: true, rated: e.rating !== null }
				: e;
		})
	}));
	return { people, items };
}
