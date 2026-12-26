import { describe, expect, it } from 'vitest';
import {
	aheadLabel,
	bggMode,
	decideWinners,
	headline,
	householdRecord,
	isBoardGameList,
	shuffleTeams,
	standings,
	teamsProblem,
	type Outcome,
	type PlayPlayer,
	type PlayResult
} from './plays';

const own = (scores: number[], extra: Partial<Outcome> = {}): Outcome => ({
	mode: 'own',
	lowWins: false,
	coopWon: null,
	players: scores.map((score) => ({ score, team: null })),
	teamScores: [],
	picked: [],
	...extra
});

describe('winners', () => {
	it('takes the highest score, or the lowest, and every tied player', () => {
		expect(decideWinners(own([3, 9, 9]))).toEqual({ won: [false, true, true] });
		expect(decideWinners(own([3, -2, 9], { lowWins: true }))).toEqual({ won: [false, true, false] });
	});

	it('asks who won when nothing was scored, except for one person alone', () => {
		expect(decideWinners(own([0, 0]))).toEqual({ error: 'Pick who won.' });
		expect(decideWinners(own([0, 0], { picked: [1, 7] }))).toEqual({ won: [false, true] });
		expect(decideWinners(own([0]))).toEqual({ won: [false] });
		expect(decideWinners(own([12]))).toEqual({ won: [false] });
	});

	it('gives everyone on a winning team the win, however uneven the teams', () => {
		const players = [0, 1, 1, 2, 1].map((team) => ({ score: null, team }));
		const o = own([], { mode: 'teams', players, teamScores: [4, 2, 4] });
		expect(decideWinners(o)).toEqual({ won: [true, false, false, true, false] });
		expect(decideWinners({ ...o, lowWins: true })).toEqual({ won: [false, true, true, false, true] });
		const none = { ...o, teamScores: [0, 0, 0] };
		expect(decideWinners(none)).toEqual({ error: 'Pick who won.' });
		expect(decideWinners({ ...none, picked: [1] })).toEqual({ won: [false, true, true, false, true] });
	});

	it('needs an answer for co-op', () => {
		const o = own([0, 0], { mode: 'coop' });
		expect(decideWinners(o)).toEqual({ error: 'Say whether you won or lost.' });
		expect(decideWinners({ ...o, coopWon: true })).toEqual({ won: [true, true] });
		expect(decideWinners({ ...o, coopWon: false })).toEqual({ won: [false, false] });
	});
});

describe('teams', () => {
	it('needs everyone placed and nobody-less teams', () => {
		expect(teamsProblem([0, 1, 1], 2)).toBeNull();
		expect(teamsProblem([0, null], 2)).toBe('Put everyone on a team.');
		expect(teamsProblem([0, 0, 2], 3)).toBe('Team 2 has nobody on it.');
		expect(teamsProblem([0], 1)).toBe('You need at least 2 teams.');
	});

	it('shuffles as evenly as possible', () => {
		for (const [players, teams] of [
			[7, 3],
			[20, 6],
			[4, 4],
			[5, 2]
		]) {
			const out = shuffleTeams(players, teams);
			const sizes = Array.from({ length: teams }, (_, t) => out.filter((x) => x === t).length);
			expect(out).toHaveLength(players);
			expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
		}
		expect(shuffleTeams(4, 2, () => 0)).not.toEqual(shuffleTeams(4, 2, () => 0.999));
	});

	it('says who is ahead', () => {
		const names = ['Team 1', 'Team 2'];
		expect(aheadLabel(names, [0, 0], false)).toBeNull();
		expect(aheadLabel(names, [3, 1], false)).toBe('Team 1 is ahead');
		expect(aheadLabel(names, [3, 1], true)).toBe('Team 2 is ahead');
		expect(aheadLabel(names, [2, 2], false)).toBe('Tie: Team 1 and Team 2');
		expect(aheadLabel(['You', 'Sam'], [2, 1], false)).toBe('You are ahead');
	});
});

describe('board games', () => {
	it('knows a board game list', () => {
		expect(isBoardGameList({ templateKey: 'board-games', providerKinds: [] })).toBe(true);
		expect(isBoardGameList({ templateKey: null, providerKinds: ['bgg:boardgame'] })).toBe(true);
		expect(isBoardGameList({ templateKey: 'movies', providerKinds: ['tmdb:movie'] })).toBe(false);
	});

	it('reads the mode from the mechanics', () => {
		const meta = (value: string) => ({ facts: [{ label: 'Mechanics', value }] });
		expect(bggMode(meta('Dice Rolling, Cooperative Game'))).toBe('coop');
		expect(bggMode(meta('Team-Based Game'))).toBe('teams');
		expect(bggMode(meta('Semi-Cooperative Game, Hand Management'))).toBeNull();
		expect(bggMode(null)).toBeNull();
	});
});

const player = (userId: number | null, name: string, over: Partial<PlayPlayer> = {}): PlayPlayer => ({
	userId,
	name,
	guest: userId === null,
	team: null,
	score: 0,
	won: false,
	...over
});
const play = (over: Partial<PlayResult>): PlayResult => ({
	id: 1,
	date: '2026-12-26',
	mode: 'own',
	lowWins: false,
	coopWon: null,
	teamScores: [],
	players: [],
	...over
});

describe('wording', () => {
	const scored = play({
		players: [
			player(2, 'Sam', { score: 8 }),
			player(1, 'Dan', { score: 10, won: true }),
			player(null, 'Jo', { score: 5 })
		]
	});

	it('names the winner, with "You" for the viewer', () => {
		expect(headline(scored, 1)).toBe('You won');
		expect(headline(scored, 2)).toBe('Dan won');
		expect(standings(scored, 1)).toEqual(['You 10 · Sam 8 · Jo 5']);
		const tie = play({ players: [player(1, 'Dan', { won: true }), player(2, 'Sam', { won: true })] });
		expect(headline(tie, 1)).toBe('Tie: You and Sam');
		expect(standings(tie, 1)).toEqual(['You, Sam']);
	});

	it('words teams and co-op', () => {
		const teams = play({
			mode: 'teams',
			teamScores: [7, 3],
			players: [player(1, 'Dan', { team: 0, won: true }), player(2, 'Sam', { team: 1 })]
		});
		expect(headline(teams, 1)).toBe('Team 1 won');
		expect(standings(teams, 1)).toEqual(['Team 1: You · 7', 'Team 2: Sam · 3']);
		const coop = play({ mode: 'coop', coopWon: true, players: [player(1, 'Dan'), player(2, 'Sam')] });
		expect(headline(coop, 1)).toBe('Everyone won');
		expect(headline({ ...coop, coopWon: false }, 1)).toBe('The game won');
	});

	it('keeps a household record, newest first', () => {
		const record = householdRecord(
			[
				play({ mode: 'coop', coopWon: false, date: '2026-12-20', players: [player(1, 'Dan')] }),
				scored,
				play({
					date: '2026-11-01',
					players: [player(1, 'Dan', { score: 6 }), player(2, 'Sam', { score: 14, won: true })]
				}),
				play({ mode: 'coop', coopWon: true, date: '2026-10-01', players: [player(2, 'Sam')] })
			],
			1
		)!;
		expect(record.members).toEqual([
			{ userId: 2, name: 'Sam', wins: 1, plays: 2 },
			{ userId: 1, name: 'You', wins: 1, plays: 2 }
		]);
		expect(record.best).toEqual({ score: 14, who: 'Sam', lowWins: false });
		expect(record.last).toEqual({ date: '2026-12-26', label: 'You won' });
		expect(record.coop).toEqual({ beaten: 1, played: 2, lastDate: '2026-12-20', lastWon: false });
		expect(householdRecord([], 1)).toBeNull();
	});
});
