// The Add panel's shortcuts: check in to something, or log it, straight from search. What isn't in a
// list yet is added first, and everything that can be refused is refused before that.

import { z } from 'zod';
import { rawDb } from '../db';
import { todayIso } from '../forms';
import { getCategoryById } from './categories';
import { addLogWithShow, afterAddPath } from './concerts';
import { findListedEpisode, loadTracker, trackedShow, watchEpisode } from './episodes';
import { addLog, firstDoneStatus, getItem, type LogInput } from './items';
import { logFromPhone } from './offline';
import { addFromProvider, findExisting } from './provider-items';
import { currentWatching, settleMine, startWatching, WatchConflict, WatchError } from './watching';
import { coverSrc, type ImageColumns } from '$lib/images';
import { isTrackedShow, validEpisode } from '$lib/episodes';
import { isIsoDate } from '$lib/journal';
import { toStored } from '$lib/ratings';
import { watchKindOf } from '$lib/watching';

const whole = z.number().int().positive();

/** Something already in a list (`itemId`), or a search result and the list to add it to */
const target = {
	itemId: whole.optional(),
	provider: z.string().max(40).optional(),
	kind: z.string().max(40).optional(),
	id: z.string().min(1).max(400).optional(), // last.fm ids are long (album-match.ts)
	categoryId: whole.optional(),
	season: z.number().int().optional(),
	episode: z.number().int().optional()
};

interface Target {
	itemId?: number;
	provider?: string;
	kind?: string;
	id?: string;
	categoryId?: number;
	season?: number;
	episode?: number;
}

function sensible(t: Target) {
	const result = [t.provider, t.kind, t.id, t.categoryId];
	if (t.itemId === undefined ? result.includes(undefined) : result.some((v) => v !== undefined)) return false;
	// TMDB ids are numbers: they go into its addresses
	if (t.provider === 'tmdb' && !/^\d{1,12}$/.test(t.id ?? '')) return false;
	if (t.season === undefined && t.episode === undefined) return true;
	return validEpisode(t.season!, t.episode!);
}

export const checkinSchema = z
	.object({ ...target, replace: z.enum(['finish', 'cancel']).optional() })
	.refine(sensible);

export const logSchema = z
	.object({
		...target,
		/** Made by the panel: sending the same one again saves nothing new */
		entryId: z.string().regex(/^[\w-]{8,64}$/),
		date: z.string().refine(isIsoDate),
		/** Out of 10 */
		rating: z.number().min(0).max(10).nullable(),
		notes: z.string().max(20000).nullish()
	})
	.refine(sensible);

const pickOf = (t: Target) =>
	t.season === undefined ? null : { season: t.season, episode: t.episode as number };

/** The item the target means, when the viewer already has it */
function existingId(userId: number, t: Target) {
	return t.itemId ?? findExisting(userId, t.provider!, t.kind!, t.id!);
}

/** Refuses an episode TMDB doesn't list, before its show is added */
async function checkListed(t: Target, pick: { season: number; episode: number } | null) {
	if (t.provider === 'tmdb' && t.kind === 'tv' && pick) {
		await findListedEpisode(t.id!, pick.season, pick.episode);
	}
}

function addTarget(userId: number, t: Target, status: string | null) {
	return addFromProvider(userId, {
		provider: t.provider!,
		kind: t.kind!,
		id: t.id!,
		categoryId: t.categoryId!,
		status,
		rating: null,
		logDate: null
	});
}

// --- What the panel shows -------------------------------------------------------------------

/** For something already in a list. Only the item itself and the viewer's own place in a show. */
export async function quickItem(userId: number, itemId: number) {
	const item = getItem(userId, itemId);
	const watch = watchKindOf(item);
	const cover = rawDb()
		.prepare(
			`SELECT kind AS img_kind, path AS img_path, thumb_path AS img_thumb, source_url AS img_source
			 FROM images WHERE item_id = ? ORDER BY id = ? DESC, id LIMIT 1`
		)
		.get(item.id, item.coverImageId) as ImageColumns | undefined;
	let seasons: { number: number; aired: number; episodeCount: number }[] = [];
	let next: { season: number; episode: number } | null = null;
	if (isTrackedShow(item)) {
		// Never fails: without TMDB there are no seasons to offer
		const t = await loadTracker(userId, trackedShow(userId, item.id), todayIso());
		if (t.ok) {
			seasons = t.seasons.map(({ number, aired, episodeCount }) => ({ number, aired, episodeCount }));
			// Caught up: nothing is next
			if (t.next && t.watched < t.aired) next = { season: t.next.season, episode: t.next.episode };
		}
	}
	return {
		id: item.id,
		title: item.title,
		subtitle: item.subtitle,
		imageUrl: cover ? coverSrc(cover) : null,
		watch,
		tmdbId: watch ? item.providerId : null,
		tracked: isTrackedShow(item),
		seasons,
		next
	};
}

// --- Check in -------------------------------------------------------------------------------

export async function quickCheckin(userId: number, input: z.infer<typeof checkinSchema>) {
	const existing = existingId(userId, input);
	if (!existing) {
		// 404 if the list isn't the viewer's, 403 if it's shared with them only to view
		getCategoryById(userId, input.categoryId!, 'edit');
		if (input.provider !== 'tmdb' || (input.kind !== 'movie' && input.kind !== 'tv'))
			throw new WatchError('Only movies and shows linked to TMDB can be checked in to.');
	}
	const item = existing ? getItem(userId, existing) : null;
	const show = item ? watchKindOf(item) === 'episode' : input.kind === 'tv';
	const pick = show ? pickOf(input) : null;
	if (show && !pick) throw new WatchError('Pick a season and episode.');

	// Asked before anything is added, so "Never mind" leaves nothing behind
	await settleMine(userId);
	const running = currentWatching(userId).live;
	const same =
		!!running &&
		running.itemId === existing &&
		running.season === (pick?.season ?? null) &&
		running.episode === (pick?.episode ?? null);
	if (running && !same && !input.replace) throw new WatchConflict(running);

	if (!existing) await checkListed(input, pick);
	const itemId = existing ?? (await addTarget(userId, input, null)).id;
	await startWatching(userId, itemId, pick, { replace: input.replace });
	return { id: itemId };
}

// --- Log it ---------------------------------------------------------------------------------

type QuickLogInput = z.infer<typeof logSchema>;
interface QuickLogResult {
	id: number;
	logId: number;
	/** Where to go now */
	next: string;
}

/** Saves under way, so a double tap waits for the first one instead of logging twice */
const saving = new Map<string, Promise<QuickLogResult>>();

export function quickLog(userId: number, input: QuickLogInput) {
	const key = `${userId}:${input.entryId}`;
	let running = saving.get(key);
	if (!running) {
		running = saveLog(userId, input).finally(() => saving.delete(key));
		saving.set(key, running);
	}
	return running;
}

async function saveLog(userId: number, input: QuickLogInput): Promise<QuickLogResult> {
	const earlier = logFromPhone(userId, input.entryId);
	if (earlier) {
		// 404 if it isn't theirs to see any more
		getItem(userId, earlier.itemId);
		return { id: earlier.itemId, logId: earlier.id, next: `/items/${earlier.itemId}` };
	}
	const log: LogInput = {
		date: input.date,
		rating: toStored(input.rating),
		notes: input.notes?.trim() || null,
		external: { offlineId: input.entryId }
	};
	const pick = pickOf(input);
	let id = existingId(userId, input);
	let created = false;
	if (!id) {
		const { category } = getCategoryById(userId, input.categoryId!, 'edit');
		await checkListed(input, pick);
		// An episode decides the show's status itself; anything else has been done, like a finished add
		const added = await addTarget(userId, input, pick ? null : firstDoneStatus(category.statuses));
		id = added.id;
		created = added.created;
	}

	// Logs are each person's own, so seeing the list is enough
	const item = getItem(userId, id);
	const { category } = getCategoryById(userId, item.categoryId);
	const next = `/items/${id}`;
	if (pick && isTrackedShow(item)) {
		const watched = await watchEpisode(userId, id, pick, log, todayIso());
		return { id, logId: watched.logId!, next };
	}
	if (created) {
		// Concert lists: the show from that day comes along
		const first = await addLogWithShow(userId, id, category, log, { promote: false });
		return { id, logId: first.log.id, next: afterAddPath(id, first.log.id, first.show) };
	}
	return { id, logId: addLog(userId, id, log, category.statuses).id, next };
}
