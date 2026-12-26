import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { setlistfmEnabled } from '$lib/server/providers/setlistfm';
import { ProviderError } from '$lib/server/providers/util';
import { addOthersThatNight, othersThatNight } from '$lib/server/services/same-night';
import { NIGHT_MAX_ADD } from '$lib/same-night';
import type { RequestHandler } from './$types';

function checkKey() {
	if (!setlistfmEnabled()) error(503, 'setlist.fm is not connected (Me → Online lookups)');
}

function providerFailure(e: unknown): never {
	if (e instanceof ProviderError) error(e.status >= 500 ? e.status : 502, e.message);
	if ((e as Error).name === 'TimeoutError') error(502, 'setlist.fm took too long to answer');
	throw e;
}

/** Who else played the venue of one of the viewer's shows, that day */
export const GET: RequestHandler = async ({ locals, url, request }) => {
	checkKey();
	try {
		return json(
			await othersThatNight(locals.user!.id, Number(url.searchParams.get('log')), { signal: request.signal })
		);
	} catch (e) {
		providerFailure(e);
	}
};

const Body = z.object({
	log: z.number().int().positive(),
	ids: z.array(z.string().max(20)).min(1).max(NIGHT_MAX_ADD)
});

export const POST: RequestHandler = async ({ locals, request }) => {
	checkKey();
	const parsed = Body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid request');
	try {
		return json(await addOthersThatNight(locals.user!.id, parsed.data.log, parsed.data.ids));
	} catch (e) {
		providerFailure(e);
	}
};
