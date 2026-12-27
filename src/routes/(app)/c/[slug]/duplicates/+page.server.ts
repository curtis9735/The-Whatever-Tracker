import { fail } from '@sveltejs/kit';
import { idOrNull } from '$lib/server/forms';
import { getCategoryBySlug } from '$lib/server/services/categories';
import {
	describeMerge,
	dismissDuplicates,
	findDuplicateGroups,
	mergeGroup
} from '$lib/server/services/merge';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	// Merging removes items for everyone the list is shared with, so it is the owner's
	const { category } = getCategoryBySlug(locals.user!.id, params.slug, 'owner');
	return {
		category: {
			id: category.id,
			name: category.name,
			slug: category.slug,
			icon: category.icon,
			color: category.color,
			statuses: category.statuses
		},
		groups: findDuplicateGroups(locals.user!.id, category.id)
	};
};

const ids = (form: FormData, name: string) =>
	form
		.getAll(name)
		.map(idOrNull)
		.filter((n): n is number => n !== null);

export const actions: Actions = {
	/** Keeps one item of a group and folds the others into it */
	merge: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		getCategoryBySlug(userId, params.slug, 'owner');
		const form = await request.formData();
		const keep = Number(form.get('keep'));
		const all = ids(form, 'ids');
		if (!all.includes(keep) || all.length < 2) return fail(400, { message: 'Pick the one to keep.' });
		const title = String(form.get('title') ?? '');
		const s = mergeGroup(
			userId,
			keep,
			all.filter((id) => id !== keep)
		);
		return { merged: `Merged${title ? ` “${title}”` : ''}: ${describeMerge(s)}.` };
	},

	/** "Not duplicates": these items stop being offered together */
	dismiss: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const { category } = getCategoryBySlug(userId, params.slug, 'owner');
		dismissDuplicates(userId, category.id, ids(await request.formData(), 'ids'));
		return { dismissed: true };
	}
};
