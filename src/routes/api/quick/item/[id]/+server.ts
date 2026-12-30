import { json } from '@sveltejs/kit';
import { parseId } from '$lib/server/forms';
import { quickItem } from '$lib/server/services/quick';
import type { RequestHandler } from './$types';

/** What the Add panel shows for something already in a list */
export const GET: RequestHandler = async ({ locals, params }) =>
	json(await quickItem(locals.user!.id, parseId(params.id)));
