// The home page's "Up next" row: what the viewer has started, then what they plan to.

import { rawDb } from '../db';
import { parseObject, parseStatuses } from '../json';
import { savedTvSeason, savedTvShow } from '../providers/tmdb';
import { daysAgoLabel } from '$lib/dates';
import {
	boundarySeason,
	buildGuide,
	computeTracker,
	episodeCode,
	isTrackedShow,
	progressLabel
} from '$lib/episodes';
import { countsAsStarted } from '$lib/status';
import { watchKindOf, type WatchKind } from '$lib/watching';
import { ME, MINE_UP_NEXT, MINE_UPDATED, mine, PROGRESS_JOIN, SEES_LIST, SHARE_JOIN } from './access';
import { watchedEpisodes } from './episodes';
import { itemStrip } from './items';

const STARTED_SHOWN = 8;
/** More than are shown, so caught-up shows that drop out don't leave the row short */
const STARTED_CONSIDERED = 60;

type Item = ReturnType<typeof itemStrip>[number];

type Card = Item & {
	/** Started items: "3 days ago", and where the viewer is */
	ago?: string;
	line?: string;
	/** Started items: what a check-in would be for, when it can be checked in to */
	kind?: WatchKind | null;
	/** Shows: the episode that is up next, when it's known */
	next?: { season: number; episode: number } | null;
};

type StartedRow = Item & {
	owner_id: number;
	provider: string | null;
	provider_kind: string | null;
	provider_id: string | null;
	custom: string;
	last_used: string;
};

export function upNext(userId: number, today: string): Card[] {
	return [...startedItems(userId, today), ...itemStrip(userId, 'planned', 12)];
}

/** [list id, status key] for every started status on the lists the viewer shows in Up next */
function startedStatuses(userId: number) {
	const lists = rawDb()
		.prepare(
			`SELECT c.id, c.statuses FROM ${ME} CROSS JOIN categories c
			 ${SHARE_JOIN}
			 WHERE ${SEES_LIST} AND ${MINE_UP_NEXT} = 1`
		)
		.all(userId) as { id: number; statuses: string }[];
	return lists.flatMap((l) =>
		parseStatuses(l.statuses)
			.filter(countsAsStarted)
			.map((s) => [l.id, s.key] as const)
	);
}

function startedItems(userId: number, today: string): Card[] {
	const wanted = startedStatuses(userId);
	if (!wanted.length) return [];
	// Last used: the viewer's newest log or dated episode (ones dated ahead don't count yet), else the
	// day their copy of the item last changed. Filtered and sorted here so big libraries stay quick.
	const rows = rawDb()
		.prepare(
			`SELECT * FROM (
				SELECT i.id, i.title, ${mine('status')} AS status, c.statuses, c.icon AS category_icon,
					c.name AS category_name, c.color AS category_color, im.kind AS img_kind, im.path AS img_path,
					im.thumb_path AS img_thumb, im.source_url AS img_source, i.user_id AS owner_id, i.provider, i.provider_kind, i.provider_id,
					i.custom, ${MINE_UPDATED} AS updated,
					COALESCE(
						NULLIF(MAX(
							COALESCE((SELECT MAX(l.date) FROM item_logs l
								WHERE l.item_id = i.id AND l.user_id = me.id AND l.date <= me.today), ''),
							COALESCE((SELECT MAX(w.watched_at) FROM episode_watches w
								WHERE w.item_id = i.id AND w.user_id = me.id AND w.watched_at <= me.today), '')
						), ''),
						MIN(date(${MINE_UPDATED} / 1000, 'unixepoch', 'localtime'), me.today)
					) AS last_used
				FROM (SELECT ? AS id, ? AS today) me
				CROSS JOIN json_each(?) k
				CROSS JOIN items i ON i.category_id = json_extract(k.value, '$[0]')
				JOIN categories c ON c.id = i.category_id
				${SHARE_JOIN}
				${PROGRESS_JOIN}
				LEFT JOIN images im ON im.id = i.cover_image_id
				WHERE ${mine('status')} = json_extract(k.value, '$[1]')
			)
			WHERE last_used >= date(?, '-6 months')
			ORDER BY last_used DESC, updated DESC, id DESC
			LIMIT ?`
		)
		.all(userId, today, JSON.stringify(wanted), today, STARTED_CONSIDERED) as StartedRow[];

	const cards: Card[] = [];
	for (const r of rows) {
		const at = whereTheyAre(userId, r, today);
		if (at === null) continue;
		// Only what the card shows: on a shared list, `custom` holds the owner's own progress
		const { id, title, status, statuses, category_icon, category_name, category_color } = r;
		const { img_kind, img_path, img_thumb, img_source } = r;
		cards.push({
			...{ id, title, status, statuses, category_icon, category_name, category_color },
			...{ img_kind, img_path, img_thumb, img_source },
			ago: daysAgoLabel(r.last_used, today),
			line: at.line,
			kind: watchKindOf({ provider: r.provider, providerKind: r.provider_kind, providerId: r.provider_id }),
			next: at.next
		});
		if (cards.length === STARTED_SHOWN) break;
	}
	return cards;
}

/**
 * The second line of a started card: the next episode of a show linked to TMDB, else the status.
 * With it, that next episode, so it can be checked in to (null when it isn't known).
 * Null when the viewer is caught up on the show. Only saved TMDB answers are used, however old:
 * the home page never waits for TMDB.
 */
function whereTheyAre(
	userId: number,
	r: StartedRow,
	today: string
): { line: string; next: Card['next'] } | null {
	const label = parseStatuses(r.statuses).find((s) => s.key === r.status)!.label;
	const show = { provider: r.provider, providerKind: r.provider_kind, providerId: r.provider_id };
	const unknown = { line: label, next: null };
	if (!isTrackedShow(show)) return unknown;

	const watched = watchedEpisodes(r.id, userId);
	// Progress typed in but not yet turned into watched episodes (the owner's only)
	const typed = r.owner_id === userId ? progressLabel(parseObject(r.custom)) : null;
	if (!watched.length && typed) return { line: typed, next: null };

	const saved = savedTvShow(r.provider_id!);
	if (!saved) return unknown;
	const b = boundarySeason(saved, today);
	const guide = buildGuide(saved, b === null ? null : savedTvSeason(r.provider_id!, b), today);
	if (!guide.seasons.length) return unknown;

	const tracker = computeTracker(guide, watched);
	// The saved answer may predate a new episode: the Calendar's dates, looked up daily, can know better
	const next = tracker.watched < tracker.aired ? tracker.next : unwatchedRelease(userId, r.id, today);
	if (!next) return null;
	const { season, episode } = next;
	return { line: `${episodeCode(season, episode)} next`, next: { season, episode } };
}

/** The first episode the Calendar has as out by today that the viewer hasn't watched */
function unwatchedRelease(userId: number, itemId: number, today: string) {
	return rawDb()
		.prepare(
			`SELECT r.season, r.episode FROM releases r
			 WHERE r.item_id = ? AND r.kind = 'episode' AND r.season > 0 AND r.episode > 0 AND r.date <= ?
				AND NOT EXISTS (SELECT 1 FROM episode_watches w WHERE w.item_id = r.item_id AND w.user_id = ?
					AND w.season = r.season AND w.episode = r.episode)
			 ORDER BY r.season, r.episode LIMIT 1`
		)
		.get(itemId, today, userId) as { season: number; episode: number } | undefined;
}
