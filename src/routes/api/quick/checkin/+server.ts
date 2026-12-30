import { error, json } from '@sveltejs/kit';
import { checkinSchema, quickCheckin } from '$lib/server/services/quick';
import { quickFailure } from '../failure';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, request }) => {
	const parsed = checkinSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid request');
	try {
		return json(await quickCheckin(locals.user!.id, parsed.data));
	} catch (e) {
		return quickFailure(e);
	}
};
