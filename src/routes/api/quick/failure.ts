import { json } from '@sveltejs/kit';
import { ProviderError } from '$lib/server/providers/util';
import { EpisodeError, tmdbProblem } from '$lib/server/services/episodes';
import { WatchConflict, WatchError } from '$lib/server/services/watching';

/** What went wrong, in words the panel can show as they are. Anything else is passed on. */
export function quickFailure(e: unknown) {
	if (e instanceof WatchConflict) {
		return json(
			{ message: e.message, conflict: { title: e.title, label: e.label, itemId: e.itemId } },
			{ status: 409 }
		);
	}
	if (e instanceof WatchError) return json({ message: e.message }, { status: e.status });
	if (e instanceof EpisodeError) return json({ message: e.message }, { status: 400 });
	if (e instanceof ProviderError || (e as Error)?.name === 'TimeoutError') {
		return json({ message: tmdbProblem(e) }, { status: 502 });
	}
	throw e;
}
