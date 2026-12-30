import { and, eq } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { db, rawDb, schema } from '../db';
import { reindexItem } from '../search/local';
import { parseObject } from '../json';
import { isIsoDate } from '$lib/journal';
import {
	bggMode,
	decideWinners,
	isBoardGameList,
	MAX_GUEST_NAME,
	MAX_PLAYERS,
	MAX_SCORE,
	teamsProblem,
	type PlayMode,
	type PlayPlayer,
	type PlayResult
} from '$lib/plays';
import type { LogPhoto } from '$lib/images';
import { listAccess } from './access';
import { getCategoryById } from './categories';
import { logHasPrice, logHasSecret, sealedFromMe } from './sealed';
import { withoutPrivate } from './price';
import { addLog, getItem, refreshAverageRating, refreshLastLogged } from './items';

/*
 * Game nights (the score pad). A play is stored once; each household member in it also gets their own
 * log (item_logs.play_id), so last-logged, status, the Journal and stats work as for any log.
 */

const score = z.number().int().min(-MAX_SCORE).max(MAX_SCORE);

export const playSchema = z.object({
	clientId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
	date: z.string().refine(isIsoDate, 'Pick a valid date.'),
	place: z.string().trim().max(200).nullable(),
	mode: z.enum(['own', 'teams', 'coop']),
	lowWins: z.boolean(),
	coopWon: z.boolean().nullable(),
	players: z
		.array(
			z.object({
				userId: z.number().int().positive().nullable(),
				name: z.string().trim().max(MAX_GUEST_NAME).default(''),
				score: score.nullable(),
				team: z
					.number()
					.int()
					.min(0)
					.max(MAX_PLAYERS - 1)
					.nullable()
			})
		)
		.min(1, 'Choose who is playing.')
		.max(MAX_PLAYERS, `No more than ${MAX_PLAYERS} players.`),
	teamScores: z.array(score).max(MAX_PLAYERS),
	picked: z
		.array(
			z
				.number()
				.int()
				.min(0)
				.max(MAX_PLAYERS - 1)
		)
		.max(MAX_PLAYERS)
});

export type PlayInput = z.input<typeof playSchema>;

export interface SavedPlay extends PlayResult {
	itemId: number;
	clientId: string;
	place: string | null;
	createdBy: number | null;
}

interface PlayRow {
	id: number;
	itemId: number;
	clientId: string;
	date: string;
	place: string | null;
	mode: PlayMode;
	lowWins: number;
	coopWon: number | null;
	teams: string | null;
	createdBy: number | null;
}

const PLAY_COLUMNS = `id, item_id AS itemId, client_id AS clientId, date, place, mode, low_wins AS lowWins,
	coop_won AS coopWon, teams, created_by AS createdBy`;

/** Members show their current name; guests and deleted accounts the one saved with the game */
function playersOf(playId: number): PlayPlayer[] {
	const rows = rawDb()
		.prepare(
			`SELECT pp.user_id AS userId, COALESCE(u.display_name, pp.name) AS name, pp.guest, pp.team, pp.score, pp.won
			 FROM play_players pp LEFT JOIN users u ON u.id = pp.user_id WHERE pp.play_id = ? ORDER BY pp.position`
		)
		.all(playId) as (Omit<PlayPlayer, 'guest' | 'won'> & { guest: number; won: number })[];
	return rows.map((p) => ({ ...p, guest: !!p.guest, won: !!p.won }));
}

const toPlay = (r: PlayRow): SavedPlay => ({
	id: r.id,
	itemId: r.itemId,
	clientId: r.clientId,
	date: r.date,
	place: r.place,
	mode: r.mode,
	lowWins: !!r.lowWins,
	coopWon: r.coopWon === null ? null : !!r.coopWon,
	teamScores: r.teams ? (JSON.parse(r.teams) as number[]) : [],
	createdBy: r.createdBy,
	players: playersOf(r.id)
});

const playById = (id: number) =>
	rawDb().prepare(`SELECT ${PLAY_COLUMNS} FROM plays WHERE id = ?`).get(id) as PlayRow | undefined;

/** The person who saved it, anyone who played, and the list's owner */
function mayChange(userId: number, ownerId: number, play: SavedPlay) {
	return userId === ownerId || userId === play.createdBy || play.players.some((p) => p.userId === userId);
}

/** A play of an item the viewer can see, when they may change it */
export function getEditablePlay(userId: number, itemId: number, playId: number) {
	const item = getItem(userId, itemId);
	const row = playById(playId);
	if (!row || row.itemId !== itemId) error(404, 'Game not found');
	const play = toPlay(row);
	if (!mayChange(userId, item.userId, play))
		error(403, "Only the people who played, whoever saved it and the list's owner can change this game.");
	return play;
}

/** The list's owner and everyone it's shared with: who can be picked as a player */
export function playMembers(userId: number, itemId: number) {
	const item = getItem(userId, itemId);
	return rawDb()
		.prepare(
			`SELECT u.id AS userId, u.display_name AS name FROM users u
			 WHERE u.id = @owner OR u.id IN (SELECT user_id FROM list_shares WHERE category_id = @list)
			 ORDER BY u.id != @me, u.display_name COLLATE NOCASE, u.id`
		)
		.all({ owner: item.userId, list: item.categoryId, me: userId }) as { userId: number; name: string }[];
}

/**
 * Saves a new game, or changes one (`playId`, or a client id that is already saved: a retry never makes
 * a second play). The winners are worked out here, and the members' logs follow the players.
 */
export function savePlay(userId: number, itemId: number, raw: unknown, playId?: number) {
	const parsed = playSchema.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		// The messages written above; anything else is a request the pad wouldn't send
		error(
			400,
			issue.code === 'custom' || issue.path.join() === 'players' ? issue.message : 'Check the game.'
		);
	}
	const input = parsed.data;
	const item = getItem(userId, itemId);
	const { category } = getCategoryById(userId, item.categoryId);
	const sqlite = rawDb();

	return sqlite.transaction(() => {
		const known = sqlite
			.prepare('SELECT id, item_id AS itemId FROM plays WHERE client_id = ?')
			.get(input.clientId) as { id: number; itemId: number } | undefined;
		if (!playId && known && known.itemId !== itemId) error(400, 'This game was already saved.');
		const id = playId ?? known?.id;
		const old = id ? getEditablePlay(userId, itemId, id) : null;
		if (!old && !isBoardGameList(category)) error(400, 'This list has no score pad.');

		const members = new Map(playMembers(userId, itemId).map((m) => [m.userId, m.name]));
		const before = new Map(old?.players.flatMap((p) => (p.userId === null ? [] : [[p.userId, p]])));
		// Deleted accounts in this game: they come back as a name with no id, and aren't guests
		const gone = new Set(old?.players.filter((p) => p.userId === null && !p.guest).map((p) => p.name));
		const seen = new Set<string>();
		const players = input.players.map((p) => {
			if (p.userId === null) {
				if (!p.name) error(400, 'Give each guest a name.');
				return { ...p, guest: !gone.has(p.name) };
			}
			// Someone who has since lost the list stays in the games they played
			const name = members.get(p.userId) ?? before.get(p.userId)?.name;
			if (!name) error(400, "Someone picked can't see this list.");
			return { ...p, name, guest: false };
		});
		const ids = players.flatMap((p) => (p.userId === null ? [] : [p.userId]));
		if (new Set(ids).size !== ids.length) error(400, 'Someone is picked twice.');
		for (const p of [...players].sort((a, b) => Number(a.guest) - Number(b.guest))) {
			const key = p.name.toLocaleLowerCase();
			if (p.guest && seen.has(key)) error(400, `${p.name} is already playing.`);
			seen.add(key);
		}

		const teams = input.mode === 'teams';
		if (teams) {
			const problem = teamsProblem(
				players.map((p) => p.team),
				input.teamScores.length
			);
			if (problem) error(400, problem);
		}
		const rows = players.map((p) => ({
			...p,
			team: teams ? p.team : null,
			score: input.mode === 'own' ? (p.score ?? 0) : null
		}));
		const lowWins = input.mode !== 'coop' && input.lowWins;
		const coopWon = input.mode === 'coop' ? input.coopWon : null;
		const result = decideWinners({
			mode: input.mode,
			lowWins,
			coopWon,
			players: rows,
			teamScores: input.teamScores,
			picked: input.picked
		});
		if ('error' in result) error(400, result.error);

		const values = {
			date: input.date,
			place: input.place || null,
			mode: input.mode,
			lowWins,
			coopWon,
			teams: teams ? input.teamScores : null
		};
		let saved = id;
		if (saved) {
			db().update(schema.plays).set(values).where(eq(schema.plays.id, saved)).run();
			db().delete(schema.playPlayers).where(eq(schema.playPlayers.playId, saved)).run();
		} else {
			saved = db()
				.insert(schema.plays)
				.values({ ...values, itemId, clientId: input.clientId, createdBy: userId })
				.returning()
				.get().id;
		}
		db()
			.insert(schema.playPlayers)
			.values(
				rows.map((p, position) => ({
					playId: saved,
					position,
					userId: p.userId,
					name: p.name,
					guest: p.guest,
					team: p.team,
					score: p.score,
					won: result.won[position]
				}))
			)
			.run();

		// Logs: new players get one, removed players lose theirs, the rest follow the date and place
		const now = new Set(ids);
		for (const gonePlayer of before.keys())
			if (!now.has(gonePlayer)) dropLog(saved, gonePlayer, itemId, old!.place);
		if (old) updateLogs(saved, itemId, old.place, values.date, values.place);
		for (const player of ids) {
			if (before.has(player)) continue;
			addLog(player, itemId, { date: values.date, location: values.place }, category.statuses, {
				withLog: (logId) =>
					db().update(schema.itemLogs).set({ playId: saved }).where(eq(schema.itemLogs.id, logId)).run()
			});
		}
		return saved;
	})();
}

/** A play's logs take its date, and its place unless someone has changed theirs */
function updateLogs(
	playId: number,
	itemId: number,
	oldPlace: string | null,
	date: string,
	place: string | null
) {
	const sqlite = rawDb();
	const logs = sqlite.prepare('SELECT user_id AS userId FROM item_logs WHERE play_id = ?').all(playId) as {
		userId: number;
	}[];
	sqlite
		.prepare('UPDATE item_logs SET date = ?, location = IIF(location IS ?, ?, location) WHERE play_id = ?')
		.run(date, oldPlace, place, playId);
	for (const { userId } of logs) refreshLastLogged(itemId, userId);
	reindexItem(itemId);
}

/**
 * Takes someone's log out of a play: deleted when the play is all there is to it, otherwise it stays
 * as an ordinary log
 */
function dropLog(playId: number, userId: number, itemId: number, place: string | null) {
	const sqlite = rawDb();
	const where = 'play_id = ? AND user_id = ?';
	sqlite
		.prepare(
			`DELETE FROM item_logs WHERE ${where} AND NOT ${logHasSecret('item_logs')} AND price IS NULL
			 AND NOT ${logHasPrice('item_logs')} AND (location IS NULL OR location IS ?)`
		)
		.run(playId, userId, place);
	sqlite.prepare(`UPDATE item_logs SET play_id = NULL WHERE ${where}`).run(playId, userId);
	refreshLastLogged(itemId, userId);
	refreshAverageRating(itemId, userId);
	reindexItem(itemId);
}

export function deletePlay(userId: number, itemId: number, playId: number) {
	rawDb().transaction(() => {
		const play = getEditablePlay(userId, itemId, playId);
		for (const p of play.players) if (p.userId !== null) dropLog(playId, p.userId, itemId, play.place);
		db()
			.delete(schema.plays)
			.where(and(eq(schema.plays.id, playId), eq(schema.plays.itemId, itemId)))
			.run();
	})();
}

/** What one person added to their own log of a play */
export interface PlayLog {
	id: number;
	userId: number;
	name: string;
	rating: number | null;
	notes: string | null;
	location: string | null;
	custom: Record<string, unknown>;
	images: LogPhoto[];
	/** It has a rating, notes or photos the viewer can't see yet (sealed.ts) */
	sealed: boolean;
}

export interface ItemPlay extends SavedPlay {
	canEdit: boolean;
	/** The logs with something of their own, by people who still have the list; the viewer's first */
	logs: PlayLog[];
}

/** An item's plays, newest first. Results are never sealed; what people wrote on their logs is. */
export function itemPlays(viewerId: number, itemId: number): ItemPlay[] {
	const item = getItem(viewerId, itemId);
	const sqlite = rawDb();
	const rows = sqlite
		.prepare(`SELECT ${PLAY_COLUMNS} FROM plays WHERE item_id = ? ORDER BY date DESC, id DESC`)
		.all(itemId) as PlayRow[];
	if (!rows.length) return [];
	const logs = sqlite
		.prepare(
			`SELECT l.id, l.play_id AS playId, l.user_id AS userId, u.display_name AS name, l.rating, l.notes,
				l.location, l.custom, ${sealedFromMe('l.user_id')} AS sealed, ${logHasSecret('l')} AS secret
			 FROM (SELECT @viewer AS id) me CROSS JOIN item_logs l JOIN items i ON i.id = l.item_id
			 JOIN users u ON u.id = l.user_id
			 WHERE l.item_id = @item AND l.play_id IS NOT NULL
			 ORDER BY l.user_id != me.id, u.display_name COLLATE NOCASE, l.id`
		)
		.all({ viewer: viewerId, item: itemId }) as (Omit<PlayLog, 'custom' | 'images' | 'sealed'> & {
		playId: number;
		custom: string;
		sealed: number;
		secret: number;
	})[];
	const images = sqlite.prepare(
		'SELECT id, kind, path, thumb_path AS thumbPath, source_url AS sourceUrl FROM images WHERE log_id = ? ORDER BY id'
	);
	return rows.map((r) => {
		const play = toPlay(r);
		return {
			...play,
			canEdit: mayChange(viewerId, item.userId, play),
			logs: logs
				.filter((l) => l.playId === r.id && listAccess(l.userId, item.categoryId))
				.map(({ playId: _, custom, sealed, secret, ...l }) => {
					const hidden = !!sealed && !!secret;
					return {
						...l,
						...(sealed ? { rating: null, notes: null } : {}),
						// What someone paid is theirs alone
						custom: sealed
							? {}
							: l.userId === viewerId
								? parseObject(custom)
								: withoutPrivate(parseObject(custom)),
						images: sealed ? [] : (images.all(l.id) as LogPhoto[]),
						sealed: hidden
					};
				})
		};
	});
}

/** How the pad starts a new game: like the latest play of this one, or as BoardGameGeek suggests */
export function padStart(userId: number, itemId: number) {
	const item = getItem(userId, itemId);
	const sqlite = rawDb();
	const row = sqlite
		.prepare(`SELECT ${PLAY_COLUMNS} FROM plays WHERE item_id = ? ORDER BY date DESC, id DESC LIMIT 1`)
		.get(itemId) as PlayRow | undefined;
	// Guests from earlier games on this list, latest first
	const guests = (
		sqlite
			.prepare(
				`SELECT pp.name FROM play_players pp JOIN plays p ON p.id = pp.play_id JOIN items i ON i.id = p.item_id
				 WHERE i.category_id = ? AND pp.guest = 1 ORDER BY p.date DESC, p.id DESC, pp.position`
			)
			.all(item.categoryId) as { name: string }[]
	).map((g) => g.name);
	const unique = new Map<string, string>();
	for (const g of guests) if (!unique.has(g.toLocaleLowerCase())) unique.set(g.toLocaleLowerCase(), g);
	return {
		last: row ? toPlay(row) : null,
		suggested: row ? null : bggMode(item.metadata),
		guests: [...unique.values()].slice(0, 30)
	};
}

/** The results of these plays, for the export */
export function playResults(ids: number[]) {
	return new Map(
		[...new Set(ids)].flatMap((id) => {
			const row = playById(id);
			if (!row) return [];
			const { date, place, mode, lowWins, coopWon, teamScores, players } = toPlay(row);
			const result = {
				date,
				place,
				mode,
				lowWins,
				coopWon,
				teamScores,
				players: players.map((p) => ({ name: p.name, team: p.team, score: p.score, won: p.won }))
			};
			return [[id, result] as const];
		})
	);
}
