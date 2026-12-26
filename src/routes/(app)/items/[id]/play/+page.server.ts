import { error, fail, isHttpError, redirect } from '@sveltejs/kit';
import { isBoardGameList } from '$lib/plays';
import { getItem } from '$lib/server/services/items';
import { getCategoryById } from '$lib/server/services/categories';
import { deletePlay, getEditablePlay, padStart, playMembers, savePlay } from '$lib/server/services/plays';
import { idOrNull, parseId, parseJsonField, todayIso } from '$lib/server/forms';
import { z } from 'zod';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, params, url }) => {
	const userId = locals.user!.id;
	const item = getItem(userId, parseId(params.id));
	const { category } = getCategoryById(userId, item.categoryId);
	const editId = url.searchParams.get('edit');
	const edit = editId === null ? null : getEditablePlay(userId, item.id, parseId(editId, 'Game'));
	if (!edit && !isBoardGameList(category)) error(404, 'This list has no score pad.');
	return {
		itemId: item.id,
		title: item.title,
		meId: userId,
		members: playMembers(userId, item.id),
		today: todayIso(),
		edit,
		...padStart(userId, item.id)
	};
};

/** The service's refusals, shown on the pad (which keeps the game) */
function refused(e: unknown) {
	if (isHttpError(e)) return fail(e.status, { message: e.body.message });
	throw e;
}

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const form = await request.formData();
		const play = parseJsonField(form, 'play', z.unknown(), { unreadable: 'Check the game.' }, '');
		if (!play.ok) return fail(400, { message: play.message });
		try {
			const playId = idOrNull(form.get('playId')) ?? undefined;
			savePlay(locals.user!.id, parseId(params.id), play.data, playId);
		} catch (e) {
			return refused(e);
		}
		return { saved: true };
	},

	delete: async ({ request, locals, params }) => {
		const id = parseId(params.id);
		const playId = parseId((await request.formData()).get('playId'), 'Game');
		try {
			deletePlay(locals.user!.id, id, playId);
		} catch (e) {
			return refused(e);
		}
		redirect(303, `/items/${id}`);
	}
};
