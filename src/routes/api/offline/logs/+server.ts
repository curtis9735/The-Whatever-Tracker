import { error, json } from '@sveltejs/kit';
import { saveOfflineLog } from '$lib/server/services/offline';
import type { RequestHandler } from './$types';

// A log the phone saved while it had no connection (signed-out callers never get here: hooks answer 401)
export const POST: RequestHandler = async ({ locals, request }) => {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		error(400, "That log isn't valid.");
	}
	return json(saveOfflineLog(locals.user!.id, body));
};
