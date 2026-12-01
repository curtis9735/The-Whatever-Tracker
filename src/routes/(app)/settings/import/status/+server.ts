import { json } from '@sveltejs/kit';
import { jobStatus, startApply } from '$lib/server/import/jobs';
import { ImportError } from '$lib/server/import/yamtrack';
import type { RequestHandler } from './$types';

/** Where an upload's import has got to (the page polls this) */
export const GET: RequestHandler = async ({ url, locals }) => {
	const status = await jobStatus(locals.user!.id, url.searchParams.get('token') ?? '');
	return json(status, { headers: { 'cache-control': 'no-store' } });
};

/** Starts the import of a previewed upload: { token, lists: { movie: id | 'new' }, includeUnmatched } */
export const POST: RequestHandler = async ({ request, locals }) => {
	let body: { token?: unknown; lists?: unknown; includeUnmatched?: unknown };
	try {
		body = await request.json();
	} catch {
		return json({ message: 'Bad request.' }, { status: 400 });
	}
	const lists = body.lists && typeof body.lists === 'object' ? (body.lists as Record<string, unknown>) : {};
	try {
		await startApply(locals.user!.id, String(body.token ?? ''), lists, body.includeUnmatched === true);
	} catch (e) {
		if (e instanceof ImportError) return json({ message: e.message }, { status: 400 });
		throw e;
	}
	return json({ ok: true });
};
