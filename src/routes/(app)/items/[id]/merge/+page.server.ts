import { error, fail, redirect } from '@sveltejs/kit';
import { getItem } from '$lib/server/services/items';
import { getCategoryById } from '$lib/server/services/categories';
import { describeMerge, mergeCandidates, mergeItems } from '$lib/server/services/merge';
import type { Actions, PageServerLoad } from './$types';

function itemId(params: { id: string }) {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(404, 'Item not found');
	return id;
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const userId = locals.user!.id;
	const item = getItem(userId, itemId(params), 'edit');
	// Merging deletes an item for everyone the list is shared with, so it is the owner's
	const { category } = getCategoryById(userId, item.categoryId, 'owner');
	const q = (url.searchParams.get('q') ?? '').slice(0, 100);
	return {
		item: { id: item.id, title: item.title, subtitle: item.subtitle },
		category: { name: category.name, icon: category.icon, slug: category.slug },
		q,
		candidates: mergeCandidates(userId, item.id, q)
	};
};

export const actions: Actions = {
	/** Folds the picked item into this one, which stays */
	merge: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const keep = itemId(params);
		const drop = Number((await request.formData()).get('drop'));
		if (!Number.isInteger(drop) || drop <= 0) return fail(400, { message: 'Pick an item to merge.' });
		const s = mergeItems(userId, keep, drop);
		redirect(303, `/items/${keep}?merged=${encodeURIComponent(`Merged: moved ${describeMerge(s)}.`)}`);
	}
};
