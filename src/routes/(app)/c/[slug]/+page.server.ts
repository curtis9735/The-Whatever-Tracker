import { isConcertList, listShows } from '$lib/server/services/concerts';
import { getCategoryBySlug } from '$lib/server/services/categories';
import { listCategoryTags, listItems, statusCounts } from '$lib/server/services/items';
import {
	bulkDelete,
	bulkStatus,
	bulkTags,
	bulkTargetIds,
	filtersFromParams,
	type BulkTarget
} from '$lib/server/services/bulk';
import { hasPlaysInCategory } from '$lib/server/services/lastfm-sync';
import { ALBUM_KINDS } from '$lib/kinds';
import { resolveListView } from '$lib/list-view';
import { compareView } from '$lib/server/services/compare';
import { allows } from '$lib/server/services/access';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const userId = locals.user!.id;
	const { category, itemFields } = getCategoryBySlug(userId, params.slug);
	const sp = url.searchParams;

	const filterable = itemFields.filter((f) => f.type === 'select' || f.type === 'multiselect');
	const fieldDef = filterable.find((f) => f.key === sp.get('field'));
	const filters = filtersFromParams(sp, itemFields);
	const sort = filters.sort!;
	// Concert lists have a "Shows" view: one row per concert the viewer logged, not one per artist
	const concerts = isConcertList(userId, category.id);
	// The Compare view is for lists someone else has too
	// (unless its owner turned that off: then a stale ?view=compare or saved default falls back to the grid)
	const shared = category.sharedWith > 0 && category.compareEnabled;
	const defaultView = resolveListView(null, category.defaultView, concerts, shared);
	const requested = resolveListView(sp.get('view'), category.defaultView, concerts, shared);
	const compare =
		requested === 'compare'
			? compareView(userId, category.id, category.statuses, {
					q: filters.q,
					tag: filters.tag,
					show: sp.get('show'),
					sort: sp.get('sort')
				})
			: null;
	// With nobody left to compare with, the grid it is
	const view = requested === 'compare' && !compare ? 'grid' : requested;
	const query = () => {
		if (view === 'shows') {
			const shows = listShows(userId, category.id, {
				q: filters.q,
				status: filters.status,
				tag: filters.tag,
				minRating: filters.minRating,
				favorite: filters.favorite,
				page: filters.page,
				pageSize: filters.pageSize
			});
			return { shows, rows: [], total: shows.total };
		}
		return { shows: null, ...listItems(userId, category.id, category.statuses, filters) };
	};
	let found = compare ? { shows: null, rows: [], total: compare.items.length } : query();
	// Past the last page (a bulk delete emptied it, or another view has fewer pages): show the last one.
	// Not a redirect, which would clear the bulk edit's result message.
	const empty = !(found.shows ? found.shows.rows : found.rows).length;
	if (!compare && empty && found.total > 0 && filters.page! > 1) {
		filters.page = Math.ceil(found.total / filters.pageSize!);
		found = query();
	}
	const { shows, rows, total } = found;

	// Tags on the list's items (for a shared list, the ones its owner and editors gave them)
	const categoryTags = listCategoryTags(category.id);

	// "Most played" is for lists of albums, and for any list the viewer has plays in
	const hasPlays =
		category.providerKinds.some((k) => (ALBUM_KINDS as readonly string[]).includes(k)) ||
		hasPlaysInCategory(userId, category.id);

	return {
		category,
		hasPlays,
		canEdit: allows(category.access, 'edit'),
		cardFields: itemFields.filter((f) => f.showOnCard),
		filterable,
		rows,
		total,
		page: filters.page!,
		pageSize: filters.pageSize!,
		// For the chips: how many items the viewer has in each of their own statuses
		statusCounts: statusCounts(userId, category.id),
		tags: categoryTags,
		filters: {
			status: filters.status,
			group: filters.group,
			tag: filters.tag,
			min: sp.get('min') ?? '',
			fav: filters.favorite,
			q: filters.q ?? '',
			field: fieldDef?.key ?? '',
			value: sp.get('value') ?? '',
			sort
		},
		concerts,
		shows: shows?.rows ?? [],
		showYears: shows?.years ?? [],
		view,
		/** The Compare view's rows and summary (null in the other views) */
		compare,
		/** Someone else has the list too: the Compare button shows in the view switcher */
		shared,
		/** The person's own default: a view other than this one has to be in the URL */
		defaultView
	};
};

/** Which items a bulk action is for: the ones ticked, or every one matching the page's filters */
async function bulkTarget(request: Request, userId: number, slug: string) {
	const form = await request.formData();
	const { category, itemFields } = getCategoryBySlug(userId, slug);
	const target: BulkTarget =
		form.get('all') === '1'
			? {
					all: true,
					filters: filtersFromParams(new URLSearchParams(String(form.get('query') ?? '')), itemFields)
				}
			: { ids: form.getAll('ids').map(Number) };
	return { form, category, ids: bulkTargetIds(userId, category.id, target) };
}

const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

export const actions: Actions = {
	bulkStatus: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const { form, category, ids } = await bulkTarget(request, userId, params.slug);
		const r = bulkStatus(userId, category.id, ids, String(form.get('status') ?? ''));
		if (r.unknown) return fail(400, { bulkError: 'Unknown status' });
		return { bulk: `Updated ${items(r.count)}`, bulkDone: 'status' };
	},

	bulkTag: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const { form, category, ids } = await bulkTarget(request, userId, params.slug);
		const add = String(form.get('add') ?? '');
		const remove = String(form.get('remove') ?? '');
		if (!add.trim() && !remove.trim()) return fail(400, { bulkError: 'Pick a tag first' });
		const r = bulkTags(userId, category.id, ids, { add, remove });
		return { bulk: `Updated ${items(r.count)}`, bulkDone: 'tag' };
	},

	bulkDelete: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const { category, ids } = await bulkTarget(request, userId, params.slug);
		const r = await bulkDelete(userId, category.id, ids);
		const skipped = r.skipped ? ` (${r.skipped} left: others have tracked them)` : '';
		return { bulk: `Deleted ${items(r.count)}${skipped}`, bulkDone: 'delete' };
	}
};
