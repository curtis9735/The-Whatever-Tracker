import { rawDb } from '../db';
import { parseRatingInput } from '$lib/ratings';
import type { FieldDef } from '$lib/types';
import { deleteStoredFiles } from '../images/store';
import { listAccess, requireAccess } from './access';
import { getCategoryById } from './categories';
import {
	deleteItemRows,
	getItem,
	getItemTags,
	listItems,
	parseTagInput,
	updateItem,
	type ListFilters
} from './items';

/*
 * Bulk edits on a list page: the same functions as editing one item at a time, once per item, with
 * the access checks done per item. Nothing from the client is trusted: items that aren't on the list
 * (or that the person may not change) are skipped.
 */

export const SORTS = ['recent', 'logged', 'rating', 'title', 'added', 'plays'] as const;

/** The list page's filters, from its query string (shared by the page and "select all") */
export function filtersFromParams(sp: URLSearchParams, itemFields: FieldDef[]): ListFilters {
	const filterable = itemFields.filter((f) => f.type === 'select' || f.type === 'multiselect');
	const fieldDef = filterable.find((f) => f.key === sp.get('field'));
	// 'recent' (Recently updated) was folded into Recently logged; old links still work
	const sortParam = sp.get('sort') === 'recent' ? 'logged' : sp.get('sort');
	const sort = (SORTS as readonly string[]).includes(sortParam ?? '')
		? (sortParam as ListFilters['sort'])
		: 'logged';
	return {
		status: sp.get('status'),
		group: sp.get('group'),
		tag: sp.get('tag'),
		minRating: parseRatingInput(sp.get('min')),
		favorite: sp.get('fav') === '1',
		q: sp.get('q')?.trim() || null,
		field:
			fieldDef && sp.get('value')
				? { key: fieldDef.key, value: sp.get('value')!, multi: fieldDef.type === 'multiselect' }
				: null,
		sort,
		page: Number(sp.get('page') ?? 1) || 1,
		pageSize: 60
	};
}

export type BulkTarget = { ids: number[] } | { all: true; filters: ListFilters };

const MAX_IDS = 20_000;

/** The items to change: the ones named, or every one matching the filters (all pages), on this list only */
export function bulkTargetIds(userId: number, categoryId: number, target: BulkTarget): number[] {
	const { category } = getCategoryById(userId, categoryId);
	if ('all' in target) {
		const { rows } = listItems(userId, categoryId, category.statuses, {
			...target.filters,
			page: 1,
			pageSize: MAX_IDS
		});
		return rows.map((r) => r.id);
	}
	const wanted = [...new Set(target.ids.filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
	if (!wanted.length) return [];
	const onList = new Set(
		(
			rawDb()
				.prepare(`SELECT id FROM items WHERE category_id = ? AND id IN (${wanted.map(() => '?').join(',')})`)
				.all(categoryId, ...wanted) as { id: number }[]
		).map((r) => r.id)
	);
	return wanted.filter((id) => onList.has(id));
}

/** Sets the viewer's own status on each item (exactly like changing it on the item page) */
export function bulkStatus(userId: number, categoryId: number, ids: number[], status: string) {
	requireAccess(listAccess(userId, categoryId), 'view', 'Category not found');
	const { category } = getCategoryById(userId, categoryId);
	if (!category.statuses.some((s) => s.key === status)) return { count: 0, unknown: true };
	let count = 0;
	rawDb().transaction(() => {
		for (const id of ids) {
			updateItem(userId, id, { status });
			count++;
		}
	})();
	return { count, unknown: false };
}

/** Adds and/or removes tags (comma separated names) on each item; needs edit access */
export function bulkTags(
	userId: number,
	categoryId: number,
	ids: number[],
	change: { add?: string | null; remove?: string | null }
) {
	requireAccess(listAccess(userId, categoryId), 'edit', 'Category not found');
	const add = parseTagInput(change.add);
	const remove = new Set(parseTagInput(change.remove).map((t) => t.toLowerCase()));
	let count = 0;
	rawDb().transaction(() => {
		for (const id of ids) {
			const item = getItem(userId, id, 'edit');
			const had = getItemTags(id);
			const keep = had.filter((t) => !remove.has(t.toLowerCase()));
			const lower = new Set(keep.map((t) => t.toLowerCase()));
			const next = [...keep, ...add.filter((t) => !lower.has(t.toLowerCase()))].slice(0, 30);
			if (next.length === had.length && next.every((t, i) => t === had[i])) continue;
			updateItem(userId, item.id, {}, next);
			count++;
		}
	})();
	return { count };
}

/** Deletes each item the viewer may delete (not ones others have tracked, unless they own the list) */
export async function bulkDelete(userId: number, categoryId: number, ids: number[]) {
	requireAccess(listAccess(userId, categoryId), 'edit', 'Category not found');
	let count = 0;
	// All the rows go in one transaction, so a failure part-way deletes nothing; image files are
	// removed after it commits (a leftover file is harmless, a missing one is not)
	const imgs = rawDb().transaction(() => {
		const all: ReturnType<typeof deleteItemRows> = [];
		for (const id of ids) {
			try {
				all.push(...deleteItemRows(userId, id));
				count++;
			} catch (e) {
				if (typeof (e as { status?: number }).status === 'number') continue; // not allowed or already gone
				throw e;
			}
		}
		return all;
	})();
	for (const img of imgs) await deleteStoredFiles(img);
	return { count, skipped: ids.length - count };
}
