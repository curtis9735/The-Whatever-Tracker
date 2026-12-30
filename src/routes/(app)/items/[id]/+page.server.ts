import { error, fail, isHttpError, redirect } from '@sveltejs/kit';
import {
	addImage,
	addLog,
	deleteImage,
	deleteItem,
	deleteLog,
	canDeleteItem,
	getItem,
	getItemDetail,
	getOwnedLog,
	imageSourcesFromForm,
	setCover,
	setCoverFromLog,
	showWithoutRating,
	updateItem,
	updateLog
} from '$lib/server/services/items';
import { offlineIdFrom } from '$lib/server/services/offline';
import { listenedTracks } from '$lib/server/services/tracks';
import { fetchSetlist } from '$lib/server/providers/setlistfm';
import { ProviderError } from '$lib/server/providers/util';
import type { SetlistEvent } from '$lib/types';
import { getCategoryById } from '$lib/server/services/categories';
import {
	linkToProvider,
	lookupFailure,
	MatchError,
	parseMatch,
	refreshMetadata
} from '$lib/server/services/provider-items';
import { parseEpisodePick, parseId, parseLogForm, todayIso } from '$lib/server/forms';
import { ImageError } from '$lib/server/images/store';
import { canFindSetlists } from '$lib/server/services/concerts';
import { isTrackedShow } from '$lib/episodes';
import { isBoardGameList } from '$lib/plays';
import { itemPlays } from '$lib/server/services/plays';
import { isIsoDate } from '$lib/journal';
import {
	EpisodeError,
	loadTracker,
	markRemaining,
	markSeason,
	removePlay,
	restorePlays,
	tmdbProblem,
	trackedShow,
	unmarkSeason,
	unwatchEpisode,
	watchEpisode,
	type UndatedPlay
} from '$lib/server/services/episodes';
import type { Actions, PageServerLoad } from './$types';

const itemId = (params: { id: string }) => parseId(params.id);

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const detail = getItemDetail(locals.user!.id, itemId(params));
	const today = todayIso();
	const tracked = isTrackedShow(detail.item);
	return {
		...detail,
		boardGame: isBoardGameList(detail.category),
		plays: itemPlays(locals.user!.id, detail.item.id),
		meId: locals.user!.id,
		// Only the viewer's own plays, and only when they have some
		tracks: detail.listening ? listenedTracks(locals.user!.id, detail.item.id, detail.item.metadata) : null,
		today,
		tracked,
		// Episodes come from TMDB: streamed, so the rest of the page never waits for it
		tracker: tracked
			? loadTracker(locals.user!.id, trackedShow(locals.user!.id, detail.item.id), today)
			: null,
		canSetlist: canFindSetlists(detail.item, detail.category),
		warn: url.searchParams.get('warn'),
		/** After a merge: what moved over (display text only) */
		merged: url.searchParams.get('merged')?.slice(0, 300) ?? null
	};
};

/** "When did you watch it?": today, another day (a log with that date), or not known (no log) */
function whenLog(form: FormData, today: string): { date: string } | null | 'invalid' {
	const when = String(form.get('when') ?? 'today');
	if (when === 'unknown') return null;
	if (when === 'date') {
		const date = String(form.get('date') ?? '');
		return isIsoDate(date) ? { date } : 'invalid';
	}
	return { date: today };
}

/**
 * Undo of a check-in also takes back the status change it made (`status_set`, from `status_was`),
 * unless the status has been changed since.
 */
function revertStatus(userId: number, id: number, form: FormData) {
	if (!form.has('status_set')) return;
	const item = getItem(userId, id);
	if (item.status !== String(form.get('status_set'))) return;
	const was = String(form.get('status_was') ?? '');
	const { category } = getCategoryById(userId, item.categoryId);
	if (was && !category.statuses.some((s) => s.key === was)) return;
	updateItem(userId, item.id, { status: was || null });
}

function episodeFailure(e: unknown) {
	if (e instanceof EpisodeError) return fail(400, { episodeError: e.message });
	if (e instanceof ProviderError || (e as Error).name === 'TimeoutError') {
		return fail(502, { episodeError: tmdbProblem(e) });
	}
	throw e;
}

async function saveImages(
	userId: number,
	target: { itemId: number } | { logId: number },
	form: FormData,
	prefix: string
) {
	const warnings: string[] = [];
	for (const src of imageSourcesFromForm(form, prefix)) {
		try {
			await addImage(userId, target, src);
		} catch (e) {
			warnings.push(
				e instanceof ImageError || e instanceof Error ? e.message : 'An image could not be saved.'
			);
		}
	}
	return warnings;
}

// Status, favorite, logs and episodes are each person's own (a rating is the average of their logs'): anyone the list is shared with,
// even to view, keeps theirs. Photos, details, links and deleting change the item for everyone.
export const actions: Actions = {
	status: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params));
		const { category } = getCategoryById(userId, item.categoryId);
		const status = String((await request.formData()).get('status') ?? '');
		if (!category.statuses.some((s) => s.key === status)) return fail(400, { message: 'Unknown status' });
		updateItem(userId, item.id, { status });
	},

	favorite: async ({ locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params));
		updateItem(userId, item.id, { favorite: !item.favorite });
	},

	/** "Show without rating": this viewer, this item (lists with sealed scores) */
	unseal: async ({ locals, params }) => {
		showWithoutRating(locals.user!.id, itemId(params));
	},

	addLog: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params));
		const { category, logFields } = getCategoryById(userId, item.categoryId);
		const form = await request.formData();
		const parsed = parseLogForm(form, category, logFields);
		if (!parsed.ok) return fail(400, { logError: parsed.error });
		// The phone's id for this log: if the reply is lost, it saves the log to send again, and the
		// server then knows it already has it
		const offlineId = offlineIdFrom(form.get('offline_id'));
		if (offlineId) parsed.data.external = { ...parsed.data.external, offlineId };
		// Shows linked to TMDB: the log can be for an episode
		const pick = isTrackedShow(item) ? parseEpisodePick(form) : null;
		if (pick === 'invalid') return fail(400, { logError: 'Pick a season and episode.' });
		let logId: number;
		let checkedIn = null;
		if (pick) {
			try {
				checkedIn = await watchEpisode(userId, item.id, pick, parsed.data, todayIso());
			} catch (e) {
				if (e instanceof EpisodeError) return fail(400, { logError: e.message });
				throw e;
			}
			logId = checkedIn.logId!;
		} else {
			logId = addLog(userId, item.id, parsed.data, category.statuses).id;
		}
		const warnings = checkedIn?.duplicate ? [] : await saveImages(userId, { logId }, form, 'logimg_');
		return { logAdded: true, logId, checkedIn, warning: warnings[0] ?? null };
	},

	/** One episode: today, another day, or "don't remember when" (marked watched, no log) */
	checkIn: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const form = await request.formData();
		const today = todayIso();
		const log = whenLog(form, today);
		if (log === 'invalid') return fail(400, { episodeError: 'Pick a valid date.' });
		const pick = { season: Number(form.get('season')), episode: Number(form.get('episode')) };
		try {
			return { checkedIn: await watchEpisode(userId, itemId(params), pick, log, today, { quick: true }) };
		} catch (e) {
			return episodeFailure(e);
		}
	},

	/** Every aired episode of a season not watched yet; with a date, as one log */
	markSeason: async ({ request, locals, params }) => {
		const form = await request.formData();
		const today = todayIso();
		const log = whenLog(form, today);
		if (log === 'invalid') return fail(400, { episodeError: 'Pick a valid date.' });
		const season = Number(form.get('season'));
		try {
			const r = await markSeason(locals.user!.id, itemId(params), season, log, today);
			return { marked: { season, ...r } };
		} catch (e) {
			return episodeFailure(e);
		}
	},

	/** Every aired episode not watched yet, without a date (e.g. after setting the show to Completed) */
	markRemaining: async ({ locals, params }) => {
		try {
			const r = await markRemaining(locals.user!.id, itemId(params), todayIso());
			return { marked: { season: null, ...r } };
		} catch (e) {
			return episodeFailure(e);
		}
	},

	/** Un-watches an episode's plays that have no log; returns them for Undo */
	unwatch: async ({ request, locals, params }) => {
		const form = await request.formData();
		const season = Number(form.get('season'));
		const episode = Number(form.get('episode'));
		const r = unwatchEpisode(locals.user!.id, itemId(params), season, episode);
		return { unwatched: { season, episode, ...r } };
	},

	/** Undo for unwatch */
	restore: async ({ request, locals, params }) => {
		const form = await request.formData();
		let plays: UndatedPlay[] = [];
		try {
			const raw = JSON.parse(String(form.get('plays') ?? '[]')) as unknown[];
			plays = raw.map((p) => {
				const { id, title, watchedAt, createdAt } = (p ?? {}) as Record<string, unknown>;
				const whole = (n: unknown) => (Number.isSafeInteger(n) && (n as number) > 0 ? (n as number) : null);
				return {
					id: whole(id),
					title: typeof title === 'string' ? title.slice(0, 300) : null,
					watchedAt: typeof watchedAt === 'string' && isIsoDate(watchedAt) ? watchedAt : null,
					createdAt: whole(createdAt)
				};
			});
		} catch {
			return fail(400, { episodeError: 'Nothing to put back.' });
		}
		restorePlays(
			locals.user!.id,
			itemId(params),
			Number(form.get('season')),
			Number(form.get('episode')),
			plays
		);
	},

	unmarkSeason: async ({ request, locals, params }) => {
		const season = Number((await request.formData()).get('season'));
		const r = unmarkSeason(locals.user!.id, itemId(params), season);
		return { unmarked: { season, ...r } };
	},

	/** One play; a check-in goes with its log */
	removePlay: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		trackedShow(userId, itemId(params));
		const form = await request.formData();
		await removePlay(userId, Number(form.get('watchId')), itemId(params));
		revertStatus(userId, itemId(params), form);
		return { removedPlay: true };
	},

	/** Re-fetches a log's setlist from setlist.fm (songs are often added in the days after a show). */
	refreshSetlist: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params));
		const log = getOwnedLog(userId, Number((await request.formData()).get('logId')));
		const current = (log.external as { setlist?: SetlistEvent } | null)?.setlist;
		// Shown under that log's button. `setlistLogId`, not `logId`: the page takes that for a log just saved
		const failed = (status: number, setlistError: string) =>
			fail(status, { setlistError, setlistLogId: log.id });
		if (log.itemId !== item.id || !current) return failed(400, 'This log has no setlist.');
		try {
			const fresh = await fetchSetlist(current.id);
			updateLog(userId, log.id, { ...log, external: { ...log.external, setlist: fresh } });
		} catch (e) {
			return failed(502, e instanceof ProviderError ? e.message : 'setlist.fm could not be reached');
		}
	},

	deleteLog: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const form = await request.formData();
		try {
			await deleteLog(userId, Number(form.get('logId')));
		} catch (e) {
			// Already deleted (a second tap on Undo)
			if (!isHttpError(e, 404)) throw e;
		}
		revertStatus(userId, itemId(params), form);
	},

	addImages: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params), 'edit');
		const form = await request.formData();
		const total = imageSourcesFromForm(form, 'img_').length;
		const warnings = await saveImages(userId, { itemId: item.id }, form, 'img_');
		const imageError =
			warnings.length > 1 ? `${warnings.length} photos couldn't be saved. ${warnings[0]}` : warnings[0];
		// A failure only when nothing was saved: otherwise the page has to reload and the picker clear,
		// or saving again would add the good ones twice
		if (imageError && warnings.length === total) return fail(400, { imageError });
		return { imagesAdded: true, imageError: imageError ?? null };
	},

	deleteImage: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		getItem(userId, itemId(params), 'edit');
		const imageId = Number((await request.formData()).get('imageId'));
		await deleteImage(userId, imageId);
	},

	cover: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params), 'edit');
		const imageId = Number((await request.formData()).get('imageId'));
		setCover(userId, item.id, imageId);
	},

	/** Uses a photo from someone's log as the cover (the list's owner only) */
	coverFromLog: async ({ request, locals, params }) => {
		const imageId = Number((await request.formData()).get('imageId'));
		try {
			await setCoverFromLog(locals.user!.id, itemId(params), imageId);
		} catch (e) {
			if (e instanceof ImageError) return fail(400, { coverError: e.message, coverImageId: imageId });
			throw e;
		}
		return { coverImageId: imageId };
	},

	refresh: async ({ locals, params }) => {
		const item = getItem(locals.user!.id, itemId(params), 'edit');
		try {
			await refreshMetadata(locals.user!.id, item.id);
			return { refreshed: true };
		} catch (e) {
			return fail(502, { message: lookupFailure(e) });
		}
	},

	/** Links an item added by hand to a TMDB/IGDB/… entry, pulling the poster and details. */
	link: async ({ request, locals, params }) => {
		const item = getItem(locals.user!.id, itemId(params), 'edit');
		const match = parseMatch(await request.formData());
		if (!match) return fail(400, { linkError: 'Pick one of the matches first.' });
		try {
			await linkToProvider(locals.user!.id, item.id, match);
			return { linked: true };
		} catch (e) {
			if (e instanceof MatchError) return fail(400, { linkError: e.message, existingId: e.existingId });
			return fail(502, { linkError: lookupFailure(e) });
		}
	},

	delete: async ({ locals, params }) => {
		const userId = locals.user!.id;
		const item = getItem(userId, itemId(params), 'edit');
		const { category } = getCategoryById(userId, item.categoryId);
		if (!canDeleteItem(userId, item)) {
			error(
				403,
				`Others have tracked this, so only ${category.ownerName ?? 'the list’s owner'} can delete it.`
			);
		}
		await deleteItem(userId, item.id);
		redirect(303, `/c/${category.slug}`);
	}
};
