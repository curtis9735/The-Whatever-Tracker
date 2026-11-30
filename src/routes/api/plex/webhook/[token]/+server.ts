import { json } from '@sveltejs/kit';
import { parsePlexBody, receivePlex } from '$lib/server/services/plex';
import type { RequestHandler } from './$types';

/** A webhook is a small JSON and, at most, a poster picture */
const MAX_BYTES = 5 * 1024 * 1024;

/** The body, or null when it is bigger than `max` (checked as it arrives, whatever Content-Length says) */
async function readCapped(request: Request, max: number) {
	if (Number(request.headers.get('content-length') ?? 0) > max) return null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			void reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks);
}

/**
 * Plex's webhook. Public: the secret in the address is the only thing that lets an event in (an
 * unknown or switched-off address is "not found"). Anything else is answered 200 at once, even when
 * the event isn't one we act on; it is handled in the background, one at a time per person.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	// The address first, so strangers never get their body read
	const probe = receivePlex(params.token, null);
	if (!probe.found) return json({ message: 'Not found' }, { status: 404 });
	let payload: unknown = null;
	try {
		const body = await readCapped(request, MAX_BYTES);
		if (!body) return json({ message: 'Too large' }, { status: 413 });
		payload = await parsePlexBody(request.headers.get('content-type'), body);
	} catch {
		/* an unreadable body is just an event we can't use */
	}
	// Plex doesn't wait for anything but the answer
	const receipt = receivePlex(params.token, payload);
	if (!receipt.found) return json({ message: 'Not found' }, { status: 404 });
	return json({ ok: true });
};
