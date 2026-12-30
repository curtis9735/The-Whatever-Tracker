import { json } from '@sveltejs/kit';
import { jobStatus, startApply } from '$lib/server/import/jobs';
import { realDay } from '$lib/server/import/plan';
import { ImportError } from '$lib/server/import/yamtrack';
import type { RequestHandler } from './$types';

/** Where an upload's import has got to (the page polls this) */
export const GET: RequestHandler = async ({ url, locals }) => {
	const since = realDay(url.searchParams.get('since'));
	const status = await jobStatus(locals.user!.id, url.searchParams.get('token') ?? '', since);
	return json(status, { headers: { 'cache-control': 'no-store' } });
};

/**
 * Starts the import of a previewed upload: { token, lists: { movie: id | 'new' }, includeUnmatched },
 * and for a reviewed one since (YYYY-MM-DD) and exclude (title keys)
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	let body: {
		token?: unknown;
		lists?: unknown;
		includeUnmatched?: unknown;
		since?: unknown;
		exclude?: unknown;
	};
	try {
		body = await request.json();
	} catch {
		return json({ message: 'Bad request.' }, { status: 400 });
	}
	const lists = body.lists && typeof body.lists === 'object' ? (body.lists as Record<string, unknown>) : {};
	// Refused rather than ignored: either one misread would bring in titles the person left out
	const exclude = body.exclude ?? [];
	if (!Array.isArray(exclude) || !exclude.every((k) => typeof k === 'string'))
		return json({ message: 'Bad request.' }, { status: 400 });
	const since = body.since ? realDay(body.since) : null;
	if (body.since && !since) return json({ message: 'That start date is not a real day.' }, { status: 400 });
	try {
		await startApply(locals.user!.id, String(body.token ?? ''), lists, body.includeUnmatched === true, {
			since,
			exclude
		});
	} catch (e) {
		if (e instanceof ImportError) return json({ message: e.message }, { status: 400 });
		throw e;
	}
	return json({ ok: true });
};
