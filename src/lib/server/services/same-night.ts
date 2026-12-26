import { error } from '@sveltejs/kit';
import { rawDb } from '../db';
import type { Category, Item } from '../db/schema';
import { plainName, searchNight, setlistfmEnabled, type NightQuery } from '../providers/setlistfm';
import { getProvider } from '../providers/registry';
import { lastfmArtistId } from '../album-match';
import { safeJson } from '../json';
import { reindexItem } from '../search/local';
import { allows } from './access';
import { addImage, addLog, createItem, getItem, getOwnedLog } from './items';
import { getCategoryById } from './categories';
import { fetchDetails, findExisting, metadataToStore } from './provider-items';
import { isConcertList, listUsesSetlists } from './concerts';
import { showPlace } from '$lib/setlists';
import { NIGHT_MAX_ADD, type NightAdded, type NightLookup, type NightStatus } from '$lib/same-night';
import type { NormalizedMetadata, SetlistEvent } from '$lib/types';

/** How long one artist look-up may take, and all of them together */
const LOOKUP_MS = 6000;
const LOOKUP_BUDGET_MS = 20_000;
/** After this many failed look-ups in a row the source is left alone */
const LOOKUP_GIVE_UP = 2;

const VIEW_ONLY = 'Only people who can edit this list can add new artists';

interface Act {
	/** Their fullest setlist that night */
	event: SetlistEvent;
	/** Every setlist ID of theirs that night */
	ids: string[];
	/** The artist already in the list, if any */
	itemId: number | null;
	/** The viewer already has a show for them that day */
	logged: boolean;
}

interface Night {
	status: NightStatus;
	acts: Act[];
	capped: boolean;
	canEdit: boolean;
	category: Category;
	date: string;
	place: string | null;
}

/** An artist, as far as we can tell them apart: MusicBrainz ID and plain names */
interface Who {
	mbid: string | null;
	names: string[];
}

function itemMbid(item: Pick<Item, 'provider' | 'providerKind' | 'providerId' | 'metadata'>) {
	if (item.providerKind !== 'artist') return null;
	if (item.provider === 'musicbrainz') return item.providerId;
	if (item.provider !== 'lastfm') return null;
	const mbid = (item.metadata as { mbid?: unknown } | null)?.mbid;
	return typeof mbid === 'string' && mbid ? mbid : null;
}

const actWho = (e: SetlistEvent): Who => ({ mbid: e.artistMbid ?? null, names: [plainName(e.artist)] });

const sharesName = (a: Who, b: Who) => a.names.some((n) => b.names.includes(n));
const sameArtist = (a: Who, b: Who) => (!!a.mbid && a.mbid === b.mbid) || sharesName(a, b);

interface ListArtist extends Who {
	id: number;
}

function listArtists(categoryId: number): ListArtist[] {
	const rows = rawDb()
		.prepare(
			`SELECT id, title, provider, provider_kind AS providerKind, provider_id AS providerId, metadata
			 FROM items WHERE category_id = ? ORDER BY id`
		)
		.all(categoryId) as {
		id: number;
		title: string;
		provider: string | null;
		providerKind: string | null;
		providerId: string | null;
		metadata: string | null;
	}[];
	return rows.map((r) => ({
		id: r.id,
		mbid: itemMbid({ ...r, metadata: r.metadata ? safeJson(r.metadata, null) : null }),
		names: [plainName(r.title)]
	}));
}

/** Items that are this artist: by MusicBrainz ID first, then by name */
function matches(artists: ListArtist[], who: Who) {
	const byId = who.mbid ? artists.filter((a) => a.mbid === who.mbid) : [];
	const byName = artists.filter((a) => !byId.includes(a) && sharesName(a, who));
	return [...byId, ...byName];
}

const savedSetlist = (external: unknown) =>
	(external as { setlist?: Partial<SetlistEvent> } | null)?.setlist ?? null;

/** The viewer's shows in this list on one day */
function showsThatDay(userId: number, categoryId: number, date: string) {
	const rows = rawDb()
		.prepare(
			`SELECT l.item_id AS itemId, l.external FROM item_logs l JOIN items i ON i.id = l.item_id
			 WHERE l.user_id = ? AND l.date = ? AND i.category_id = ?`
		)
		.all(userId, date, categoryId) as { itemId: number; external: string | null }[];
	return rows.map((r) => ({
		itemId: r.itemId,
		setlist: savedSetlist(r.external ? safeJson(r.external, null) : null)
	}));
}

/** Where the show was: the attached setlist, else "Venue, City" as typed */
function whereWas(date: string, external: unknown, location: string | null): NightQuery | null {
	const sl = savedSetlist(external);
	if (sl?.venue) return { date, venueId: sl.venueId, venue: sl.venue, city: sl.city };
	const [venue, ...rest] = (location ?? '').split(',').map((p) => p.trim());
	return venue ? { date, venue, city: rest.filter(Boolean).slice(0, 2).join(', ') } : null;
}

async function lookUpNight(userId: number, logId: number, signal?: AbortSignal): Promise<Night> {
	const log = getOwnedLog(userId, logId);
	const item = getItem(userId, log.itemId);
	const { category } = getCategoryById(userId, item.categoryId);
	const night: Night = {
		status: 'off',
		acts: [],
		capped: false,
		canEdit: allows(item.access, 'edit'),
		category,
		date: log.date,
		place: log.location
	};
	const concerts =
		isConcertList(userId, category.id) || category.providerKinds.includes('musicbrainz:artist');
	if (!concerts || !listUsesSetlists(category) || !setlistfmEnabled()) return night;
	const where = whereWas(log.date, log.external, log.location);
	if (!where) return { ...night, status: 'no-venue' };

	const { events, capped } = await searchNight(where, signal);
	// A venue name on its own can belong to places in different towns
	if (!where.venueId && !where.city && new Set(events.map((e) => e.venueId ?? e.city)).size > 1) {
		return { ...night, status: 'ambiguous' };
	}

	const own = savedSetlist(log.external);
	const self: Who = {
		mbid: itemMbid(item) ?? own?.artistMbid ?? null,
		names: [plainName(item.title), ...(own?.artist ? [plainName(own.artist)] : [])]
	};
	const artists = listArtists(category.id);
	const shows = showsThatDay(userId, category.id, log.date);

	const grouped: { who: Who; events: SetlistEvent[] }[] = [];
	for (const e of events) {
		const who = actWho(e);
		if (sameArtist(who, self) || e.id === own?.id) continue;
		const group = grouped.find((g) => sameArtist(g.who, who));
		if (group) group.events.push(e);
		else grouped.push({ who, events: [e] });
	}

	const acts: Act[] = [];
	for (const g of grouped) {
		const found = matches(artists, g.who);
		if (found.some((a) => a.id === item.id)) continue;
		const ids = g.events.map((e) => e.id);
		const logged = shows.some(
			(s) =>
				found.some((a) => a.id === s.itemId) ||
				(!!s.setlist?.id && ids.includes(s.setlist.id)) ||
				(!!g.who.mbid && s.setlist?.artistMbid === g.who.mbid)
		);
		const event = g.events.reduce((best, e) => (e.songs.length > best.songs.length ? e : best));
		acts.push({ event, ids, itemId: found[0]?.id ?? null, logged });
	}
	acts.sort((a, b) => a.event.artist.localeCompare(b.event.artist, 'en', { sensitivity: 'base' }));
	const place = log.location || (own?.venue ? showPlace(own as SetlistEvent) : null);
	return { ...night, status: 'ok', acts, capped, place };
}

/** Who else played where one of the viewer's own shows was, that day */
export async function othersThatNight(
	userId: number,
	logId: number,
	{ signal }: { signal?: AbortSignal } = {}
): Promise<NightLookup> {
	const night = await lookUpNight(userId, logId, signal);
	return {
		status: night.status,
		canEdit: night.canEdit,
		capped: night.capped,
		saved: night.acts.filter((a) => a.logged).length,
		acts: night.acts
			.filter((a) => !a.logged)
			.map((a) => ({
				id: a.event.id,
				name: a.event.artist,
				mbid: a.event.artistMbid ?? null,
				songs: a.event.songs.length,
				inList: a.itemId !== null
			}))
	};
}

interface Found {
	provider: string;
	kind: 'artist';
	id: string;
	details: NormalizedMetadata;
}

/** Gives up on a look-up that takes too long, whether or not the source honors the signal */
async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			run(controller.signal),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort();
					reject(new Error('Lookup timed out'));
				}, ms);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The artist's details from last.fm (for last.fm lists, when it means the same artist) or from
 * MusicBrainz. Only with a MusicBrainz ID: a name alone could be someone else.
 */
async function artistDetails(
	category: Category,
	e: SetlistEvent,
	signal: AbortSignal
): Promise<Found | null> {
	const mbid = e.artistMbid;
	if (!mbid) return null;
	if (category.providerKinds.includes('lastfm:artist') && getProvider('lastfm')?.enabled()) {
		const id = lastfmArtistId(e.artist);
		const details = await fetchDetails('lastfm', 'artist', id, signal).catch(() => null);
		if (details?.mbid === mbid) return { provider: 'lastfm', kind: 'artist', id: details.id, details };
	}
	if (!getProvider('musicbrainz')?.enabled()) return null;
	const details = await fetchDetails('musicbrainz', 'artist', mbid, signal);
	return { provider: 'musicbrainz', kind: 'artist', id: mbid, details };
}

/** Adds a show for each ticked act. Running it again doesn't add them twice. */
export async function addOthersThatNight(
	userId: number,
	logId: number,
	setlistIds: string[]
): Promise<NightAdded> {
	const wanted = [...new Set(setlistIds)];
	if (wanted.length > NIGHT_MAX_ADD) error(400, `Add up to ${NIGHT_MAX_ADD} shows at a time`);
	const night = await lookUpNight(userId, logId);
	if (night.status !== 'ok') error(400, 'That night can’t be looked up any more');
	const picked = new Set<Act>();
	for (const id of wanted) {
		const act = night.acts.find((a) => a.ids.includes(id));
		if (!act) error(400, 'The list for that night has changed. Look it up again.');
		picked.add(act);
	}

	const { category, date } = night;
	const result: NightAdded = { added: [], failed: [] };
	const deadline = Date.now() + LOOKUP_BUDGET_MS;
	let misses = 0;
	for (const act of night.acts.filter((a) => picked.has(a))) {
		if (act.logged) continue;
		const e = act.event;
		try {
			let found: Found | null = null;
			const left = deadline - Date.now();
			if (act.itemId === null && night.canEdit && left > 0 && misses < LOOKUP_GIVE_UP) {
				try {
					found = await within(Math.min(LOOKUP_MS, left), (signal) => artistDetails(category, e, signal));
					misses = 0;
				} catch {
					misses++;
				}
			}

			// Checked again here, with nothing awaited before the writes, so two taps can't add it twice
			const who = actWho(e);
			const existing = matches(listArtists(category.id), who);
			const shows = showsThatDay(userId, category.id, date);
			if (shows.some((s) => s.setlist?.id === e.id || existing.some((a) => a.id === s.itemId))) continue;

			let itemId = existing[0]?.id ?? null;
			let art: string | undefined;
			if (itemId === null) {
				if (!night.canEdit) {
					result.failed.push({ id: e.id, name: e.artist, message: VIEW_ONLY });
					continue;
				}
				// The owner can only have each source entry once: if it's on another list, leave it unlinked
				if (found && findExisting(category.userId, found.provider, found.kind, found.id, { ownOnly: true })) {
					found = null;
				}
				const d = found?.details;
				itemId = createItem(userId, {
					categoryId: category.id,
					title: d?.title || e.artist,
					subtitle: d?.subtitle ?? null,
					description: d?.description ?? null,
					status: category.statuses[0]?.key ?? null,
					...(found && d
						? {
								provider: found.provider,
								providerKind: found.kind,
								providerId: found.id,
								externalUrl: d.url ?? null,
								// setlist.fm's ID, which last.fm sometimes leaves out
								metadata: { ...metadataToStore(d), mbid: e.artistMbid }
							}
						: {})
				}).id;
				art = d?.largeImageUrl ?? d?.imageUrl;
			}
			addLog(
				userId,
				itemId,
				{ date, location: night.place || showPlace(e), external: { setlist: e } },
				category.statuses
			);
			result.added.push({ itemId, name: e.artist });
			if (art) {
				// A photo that can't be saved is no reason to report the show as failed
				await addImage(userId, { itemId }, { type: 'url', url: art, linkOnly: true }).catch(() => {});
				reindexItem(itemId);
			}
		} catch (err) {
			const message = (err as { body?: { message?: string } }).body?.message ?? 'Couldn’t be saved';
			result.failed.push({ id: e.id, name: e.artist, message });
		}
	}
	return result;
}
