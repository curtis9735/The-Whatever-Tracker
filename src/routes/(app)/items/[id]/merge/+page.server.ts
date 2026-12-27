import { fail, redirect } from '@sveltejs/kit';
import { idOrNull, parseId } from '$lib/server/forms';
import { getItem, getItemDetail } from '$lib/server/services/items';
import { imageSrc } from '$lib/images';
import { getCategoryById } from '$lib/server/services/categories';
import { describeMerge, mergeCandidates, mergeItems } from '$lib/server/services/merge';
import type { Actions, PageServerLoad } from './$types';

const itemId = (params: { id: string }) => parseId(params.id);

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const userId = locals.user!.id;
	const item = getItem(userId, itemId(params), 'edit');
	// Merging deletes an item for everyone the list is shared with, so it is the owner's
	const { category } = getCategoryById(userId, item.categoryId, 'owner');
	const q = (url.searchParams.get('q') ?? '').slice(0, 100);
	return {
		item: {
			id: item.id,
			title: item.title,
			subtitle: item.subtitle,
			rating: item.rating,
			imageUrl: imageSrc(getItemDetail(userId, item.id).cover)
		},
		category: { name: category.name, icon: category.icon, color: category.color },
		q,
		candidates: mergeCandidates(userId, item.id, q)
	};
};

export const actions: Actions = {
	/** Folds the picked item into this one, which stays */
	merge: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const keep = itemId(params);
		const drop = idOrNull((await request.formData()).get('drop'));
		if (drop === null) return fail(400, { message: 'Pick an item to merge.' });
		const s = mergeItems(userId, keep, drop);
		redirect(303, `/items/${keep}?merged=${encodeURIComponent(`Merged: ${describeMerge(s)}.`)}`);
	}
};
