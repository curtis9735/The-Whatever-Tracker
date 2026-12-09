import { json } from '@sveltejs/kit';
import { getListenbrainzAccount } from '$lib/server/services/listenbrainz-sync';
import type { RequestHandler } from './$types';

/** The signed-in person's own ListenBrainz import status, for the settings page to poll */
export const GET: RequestHandler = async ({ locals }) => {
	const account = getListenbrainzAccount(locals.user!.id);
	return json(account ? { connected: true, ...account } : { connected: false }, {
		headers: { 'Cache-Control': 'no-store' }
	});
};
