import { rawDb } from '../../db';
import {
	ME,
	MINE_UP_NEXT,
	MINE_UPDATED,
	mine,
	PROGRESS_JOIN,
	SEES_LIST,
	SHARE_JOIN,
	seesList
} from '../access';
import type { Image } from '../../db/schema';
import { logEpisodesSql } from './logs';

// --- Dashboard ------------------------------------------------------------------------

/** The viewer's latest logs, on lists they still have */
export function recentActivity(userId: number, limit = 15) {
	return rawDb()
		.prepare(
			`SELECT l.id AS log_id, l.date, l.rating AS log_rating, l.notes, l.location, ${logEpisodesSql('l')} AS ep,
				i.id AS item_id, i.title, c.name AS category_name, c.icon AS category_icon,
				c.color AS category_color, im.kind AS img_kind, im.path AS img_path, im.thumb_path AS img_thumb, im.source_url AS img_source
			 FROM ${ME} CROSS JOIN item_logs l
			 JOIN items i ON i.id = l.item_id
			 JOIN categories c ON c.id = i.category_id
			 LEFT JOIN images im ON im.id = i.cover_image_id
			 WHERE l.user_id = me.id AND l.source IS NULL AND ${seesList()}
			 ORDER BY l.date DESC, l.id DESC
			 LIMIT ?`
		)
		.all(userId, limit) as {
		log_id: number;
		date: string;
		log_rating: number | null;
		notes: string | null;
		location: string | null;
		ep: string;
		item_id: number;
		title: string;
		category_name: string;
		category_icon: string;
		category_color: string;
		img_kind: Image['kind'] | null;
		img_path: string | null;
		img_thumb: string | null;
		img_source: string | null;
	}[];
}

/**
 * Items the viewer has in a "planned" status (from lists they show in Up next) or as favorites,
 * newest first. On shared lists it's their own status and favorites, and their own Up next choice.
 */
export function itemStrip(userId: number, kind: 'planned' | 'favorites', limit = 12) {
	const rows = rawDb()
		.prepare(
			`SELECT i.id, i.title, ${mine('status')} AS status, c.statuses, c.icon AS category_icon, c.name AS category_name,
				c.color AS category_color, im.kind AS img_kind, im.path AS img_path, im.thumb_path AS img_thumb, im.source_url AS img_source
			 FROM ${ME} CROSS JOIN items i
			 JOIN categories c ON c.id = i.category_id
			 ${SHARE_JOIN}
			 ${PROGRESS_JOIN}
			 LEFT JOIN images im ON im.id = i.cover_image_id
			 WHERE ${SEES_LIST} AND ${
					kind === 'favorites'
						? `${mine('favorite')} = 1`
						: // The planned filter is in SQL: thousands of newer imported albums must not push planned items out of the window
							`${MINE_UP_NEXT} = 1 AND EXISTS (SELECT 1 FROM json_each(c.statuses) s
								WHERE json_extract(s.value, '$.key') = ${mine('status')} AND json_extract(s.value, '$.group') = 'planned')`
				}
			 ORDER BY ${MINE_UPDATED} DESC
			 LIMIT ?`
		)
		.all(userId, limit) as {
		id: number;
		title: string;
		status: string | null;
		statuses: string;
		category_icon: string;
		category_name: string;
		category_color: string;
		img_kind: Image['kind'] | null;
		img_path: string | null;
		img_thumb: string | null;
		img_source: string | null;
	}[];
	return rows;
}
