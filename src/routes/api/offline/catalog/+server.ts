import { json } from '@sveltejs/kit';
import { offlineCatalog } from '$lib/server/services/offline';
import type { RequestHandler } from './$types';

// The list items' titles the phone keeps so it can find them offline. Never cached by anyone else.
export const GET: RequestHandler = async ({ locals }) => {
	return json(offlineCatalog(locals.user!.id), { headers: { 'Cache-Control': 'private, no-store' } });
};
