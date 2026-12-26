/* The rules of the score pad: who won, teams, and how a play is worded. Shared by the pad and the server. */

export type PlayMode = 'own' | 'teams' | 'coop';

export const MAX_PLAYERS = 20;
export const MAX_GUEST_NAME = 40;
export const MAX_SCORE = 999_999;

export const COOP_MECHANIC = 'Cooperative Game';
export const TEAM_MECHANIC = 'Team-Based Game';

export function isBoardGameList(list: { templateKey?: string | null; providerKinds: string[] }) {
	return list.templateKey === 'board-games' || list.providerKinds.includes('bgg:boardgame');
}

/** What BoardGameGeek's mechanics say about how a game is scored (Semi-Cooperative doesn't count) */
export function bggMode(metadata: unknown): 'coop' | 'teams' | null {
	const facts = (metadata as { facts?: { label: string; value: string }[] } | null)?.facts;
	if (!Array.isArray(facts)) return null;
	const mechanics = String(facts.find((f) => f?.label === 'Mechanics')?.value ?? '').split(', ');
	if (mechanics.includes(COOP_MECHANIC)) return 'coop';
	return mechanics.includes(TEAM_MECHANIC) ? 'teams' : null;
}

export const clampScore = (n: number) =>
	Number.isFinite(n) ? Math.max(-MAX_SCORE, Math.min(MAX_SCORE, Math.trunc(n))) : 0;

/** Every score is 0: the game had none, so the winner is picked by hand */
export const unscored = (scores: number[]) => scores.every((s) => s === 0);

/** Which scores win: the highest (or lowest), all of them on a tie */
export function bestIndexes(scores: number[], lowWins: boolean): number[] {
	if (!scores.length) return [];
	const best = lowWins ? Math.min(...scores) : Math.max(...scores);
	return scores.flatMap((s, i) => (s === best ? [i] : []));
}

export interface Outcome {
	mode: PlayMode;
	lowWins: boolean;
	coopWon: boolean | null;
	players: { score: number | null; team: number | null }[];
	teamScores: number[];
	/** The winners picked by hand when there are no scores: player positions, or team numbers */
	picked: number[];
}

/** Whether each player won, or why it can't be decided yet */
export function decideWinners(o: Outcome): { won: boolean[] } | { error: string } {
	if (o.mode === 'coop') {
		if (o.coopWon === null) return { error: 'Say whether you won or lost.' };
		return { won: o.players.map(() => o.coopWon!) };
	}
	// One person alone has nobody to beat
	if (o.mode === 'own' && o.players.length < 2) return { won: o.players.map(() => false) };
	const scores = o.mode === 'teams' ? o.teamScores : o.players.map((p) => p.score ?? 0);
	let winners = bestIndexes(scores, o.lowWins);
	if (unscored(scores)) {
		winners = o.picked.filter((i) => i >= 0 && i < scores.length);
		if (!winners.length) return { error: 'Pick who won.' };
	}
	return { won: o.players.map((p, i) => winners.includes(o.mode === 'teams' ? p.team! : i)) };
}

/** Why these teams can't be used yet, or null */
export function teamsProblem(teams: (number | null)[], teamCount: number): string | null {
	if (teamCount < 2) return 'You need at least 2 teams.';
	if (teams.some((t) => t === null || t < 0 || t >= teamCount)) return 'Put everyone on a team.';
	for (let t = 0; t < teamCount; t++) if (!teams.includes(t)) return `Team ${t + 1} has nobody on it.`;
	return null;
}

/** A random team for each of `players` people, the teams as even as they can be */
export function shuffleTeams(players: number, teamCount: number, random = Math.random): number[] {
	const out = Array.from({ length: players }, (_, i) => i % teamCount);
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

export function nameList(names: string[]) {
	return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** "Team 1 is ahead" / "Tie: Team 1 and Team 2"; null before anyone has scored */
export function aheadLabel(names: string[], scores: number[], lowWins: boolean) {
	if (names.length < 2 || unscored(scores)) return null;
	const best = bestIndexes(scores, lowWins).map((i) => names[i]);
	return best.length === 1
		? `${best[0]} ${best[0] === 'You' ? 'are' : 'is'} ahead`
		: `Tie: ${nameList(best)}`;
}

export interface PlayPlayer {
	userId: number | null;
	name: string;
	guest: boolean;
	team: number | null;
	score: number | null;
	won: boolean;
}

export interface PlayResult {
	id: number;
	date: string;
	mode: PlayMode;
	lowWins: boolean;
	coopWon: boolean | null;
	teamScores: number[];
	players: PlayPlayer[];
}

const called = (p: PlayPlayer, me: number) => (p.userId === me ? 'You' : p.name);

/** "You won", "Tie: You and Sam", "Team 1 won", "Everyone won", "The game won" */
export function headline(play: PlayResult, me: number) {
	const winners = play.players.filter((p) => p.won);
	if (play.mode === 'coop') {
		if (!play.coopWon) return 'The game won';
		return play.players.length > 1 ? 'Everyone won' : `${called(play.players[0], me)} won`;
	}
	if (!winners.length) return 'Solo game';
	if (play.mode === 'teams') {
		const teams = [...new Set(winners.map((p) => p.team!))].sort((a, b) => a - b);
		const names = teams.map((t) => `Team ${t + 1}`);
		return names.length === 1 ? `${names[0]} won` : `Tie: ${nameList(names)}`;
	}
	const names = winners.map((p) => called(p, me));
	return names.length === 1 ? `${names[0]} won` : `Tie: ${nameList(names)}`;
}

/** The lines under the headline: scores (best first), teams with their members, or just the names */
export function standings(play: PlayResult, me: number): string[] {
	const scored = play.mode === 'teams' ? !unscored(play.teamScores) : play.players.some((p) => p.score);
	if (play.mode === 'teams') {
		return play.teamScores.map((score, t) => {
			const members = play.players.filter((p) => p.team === t).map((p) => called(p, me));
			return `Team ${t + 1}: ${members.join(', ')}${scored ? ` · ${score}` : ''}`;
		});
	}
	if (play.mode === 'own' && scored) {
		const sorted = [...play.players].sort((a, b) => (a.score! - b.score!) * (play.lowWins ? 1 : -1));
		return [sorted.map((p) => `${called(p, me)} ${p.score}`).join(' · ')];
	}
	return [play.players.map((p) => called(p, me)).join(', ')];
}

export interface HouseholdRecord {
	/** Each household member who has played a game that wasn't co-op */
	members: { userId: number; name: string; wins: number; plays: number }[];
	best: { score: number; who: string; lowWins: boolean } | null;
	last: { date: string; label: string } | null;
	coop: { beaten: number; played: number; lastDate: string; lastWon: boolean } | null;
}

/** The record of one game from its plays, newest first */
export function householdRecord(plays: PlayResult[], me: number): HouseholdRecord | null {
	if (!plays.length) return null;
	const versus = plays.filter((p) => p.mode !== 'coop');
	const coop = plays.filter((p) => p.mode === 'coop');

	const members = new Map<number, HouseholdRecord['members'][number]>();
	for (const play of versus) {
		for (const p of play.players) {
			if (p.userId === null) continue;
			const m = members.get(p.userId) ?? { userId: p.userId, name: called(p, me), wins: 0, plays: 0 };
			m.plays++;
			if (p.won) m.wins++;
			members.set(p.userId, m);
		}
	}

	// Team totals and one person's score don't compare, nor do highest-wins and lowest-wins games:
	// the best score is among plays scored like the latest scored one
	const scoresOf = (p: PlayResult) =>
		p.mode === 'teams' ? p.teamScores : p.players.map((x) => x.score ?? 0);
	const scored = versus.filter((p) => !unscored(scoresOf(p)));
	let best: HouseholdRecord['best'] = null;
	const like = scored[0];
	for (const play of scored) {
		if (play.mode !== like.mode || play.lowWins !== like.lowWins) continue;
		const scores = scoresOf(play);
		const at = bestIndexes(scores, play.lowWins);
		const score = scores[at[0]];
		if (best && (play.lowWins ? score >= best.score : score <= best.score)) continue;
		const who = play.players.filter((p, i) => at.includes(play.mode === 'teams' ? p.team! : i));
		best = { score, who: nameList(who.map((p) => called(p, me))), lowWins: play.lowWins };
	}

	const won = versus.find((p) => p.players.some((x) => x.won));
	return {
		members: [...members.values()].sort((a, b) => b.wins - a.wins || b.plays - a.plays),
		best,
		last: won ? { date: won.date, label: headline(won, me) } : null,
		coop: coop.length
			? {
					beaten: coop.filter((p) => p.coopWon).length,
					played: coop.length,
					lastDate: coop[0].date,
					lastWon: !!coop[0].coopWon
				}
			: null
	};
}
