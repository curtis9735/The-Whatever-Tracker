// The game on the score pad, as it is kept on the phone while it's being played

import { newEntryId } from '$lib/offline/helpers';
import { teamsProblem, unscored, type PlayMode } from '$lib/plays';
import type { PlayInput } from '$lib/server/services/plays';
import type { PageData } from './$types';

export interface PadPlayer {
	/** Tells players apart on this pad */
	key: number;
	/** null for a guest (or a deleted account) */
	userId: number | null;
	name: string;
	score: number;
	team: number | null;
}

export interface Pad {
	clientId: string;
	step: 'teams' | 'score' | 'finish';
	mode: PlayMode;
	lowWins: boolean;
	coopWon: boolean | null;
	players: PadPlayer[];
	/** One score per team; its length is the number of teams */
	teamScores: number[];
	/** "Who won?" when there are no scores: player keys, or team numbers */
	wonKeys: number[];
	wonTeams: number[];
	date: string;
	place: string;
}

export const nextKey = (pad: Pad) => Math.max(0, ...pad.players.map((p) => p.key)) + 1;

export const teamsIssue = (pad: Pad) =>
	teamsProblem(
		pad.players.map((p) => p.team),
		pad.teamScores.length
	);

/** Where scoring happens for this mode: teams have to be picked first */
export const scoringStep = (pad: Pad): Pad['step'] =>
	pad.mode === 'teams' && teamsIssue(pad) ? 'teams' : 'score';

/** An empty pad, one like the latest game, or the game being changed */
export function startPad(data: PageData): Pad {
	const members = new Map(data.members.map((m) => [m.userId, m.name]));
	const { edit, last } = data;
	const from = edit ?? last;
	// A new game leaves out people who can't see the list any more, and deleted accounts
	const before = (from?.players ?? []).filter(
		(p) => edit || (p.userId === null ? p.guest : members.has(p.userId))
	);
	const players: PadPlayer[] = before.map((p, i) => ({
		key: i + 1,
		userId: p.userId,
		name: p.name,
		score: edit ? (p.score ?? 0) : 0,
		team: p.team
	}));
	if (!from) {
		players.push({ key: 1, userId: data.meId, name: members.get(data.meId)!, score: 0, team: null });
	}
	const teamCount = Math.max(2, from?.teamScores.length ?? 0);
	const teamScores = Array.from({ length: teamCount }, (_, t) => edit?.teamScores[t] ?? 0);
	const won = before.map((p, i) => ({ ...p, key: i + 1 })).filter((p) => edit && p.won);
	const pad: Pad = {
		clientId: edit?.clientId ?? newEntryId(),
		step: 'score',
		mode: from?.mode ?? data.suggested ?? 'own',
		lowWins: from?.lowWins ?? false,
		coopWon: edit?.coopWon ?? null,
		players,
		teamScores,
		wonKeys: edit && unscored(players.map((p) => p.score)) ? won.map((p) => p.key) : [],
		wonTeams: edit && unscored(teamScores) ? [...new Set(won.flatMap((p) => p.team ?? []))] : [],
		date: edit?.date ?? data.today,
		place: edit?.place ?? ''
	};
	pad.step = scoringStep(pad);
	return pad;
}

/** What is sent to the server, which works out the winners */
export function toInput(pad: Pad): PlayInput {
	return {
		clientId: pad.clientId,
		date: pad.date,
		place: pad.place.trim() || null,
		mode: pad.mode,
		lowWins: pad.lowWins,
		coopWon: pad.coopWon,
		players: pad.players.map((p) => ({ userId: p.userId, name: p.name, score: p.score, team: p.team })),
		teamScores: pad.mode === 'teams' ? pad.teamScores : [],
		picked:
			pad.mode === 'teams'
				? pad.wonTeams
				: pad.players.flatMap((p, i) => (pad.wonKeys.includes(p.key) ? [i] : []))
	};
}

/** localStorage can be full, blocked or missing: the pad still works without it */
export function loadPad(key: string, data: PageData): Pad | null {
	try {
		const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Pad | null;
		if (!saved?.clientId || !Array.isArray(saved.players) || !Array.isArray(saved.teamScores)) return null;
		const members = new Set(data.members.map((m) => m.userId));
		const pad = {
			...saved,
			players: saved.players.filter((p) => p.userId === null || members.has(p.userId))
		};
		if (pad.mode === 'teams' && teamsIssue(pad)) pad.step = 'teams';
		return pad;
	} catch {
		return null;
	}
}

export function storePad(key: string, json: string | null) {
	try {
		if (json === null) localStorage.removeItem(key);
		else localStorage.setItem(key, json);
	} catch {
		// Kept only while the page is open
	}
}
