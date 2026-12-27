import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-plays-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const plays = await import('./services/plays');
const { mergeItems } = await import('./services/merge');
const { deleteUser } = await import('./services/users');
const links = await import('./services/share-links');
const { normalizeBggThing } = await import('./providers/bgg');
const exportGet = (await import('../../routes/(app)/settings/export/+server')).GET;

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

/** Daniel's board games, shared with Erin and Vic (view only). Otto isn't on the list. */
function household() {
	const owner = person('Daniel');
	const erin = person('Erin');
	const vic = person('Vic');
	const outsider = person('Otto');
	const list = createCategoryFromTemplate(owner.id, 'board-games');
	saveShares(owner.id, list.id, [
		{ userId: erin.id, role: 'edit' },
		{ userId: vic.id, role: 'view' }
	]);
	const item = items.createItem(owner.id, { categoryId: list.id, title: 'Azul', status: 'owned' });
	return { owner, erin, vic, outsider, list, item };
}

const member = (u: { id: number }, score = 0, team: number | null = null) => ({
	userId: u.id as number | null,
	name: '',
	score,
	team
});
const guest = (name: string, score = 0, team: number | null = null) => ({
	userId: null,
	name,
	score,
	team
});
let games = 0;
const game = (over: Partial<import('./services/plays').PlayInput>) => ({
	clientId: `game-${++games}-abcdefgh`,
	date: '2026-12-01',
	place: null,
	mode: 'own' as const,
	lowWins: false,
	coopWon: null,
	players: [],
	teamScores: [],
	picked: [],
	...over
});

const logsOf = (itemId: number) =>
	db()
		.select()
		.from(schema.itemLogs)
		.all()
		.filter((l) => l.itemId === itemId);

describe('saving a game', () => {
	it('gives each member a log and works out the winners', () => {
		const { owner, erin, vic, item } = household();
		const players = [member(owner, 10), member(erin, 12), guest('Jo', 5)];
		// Someone the list is shared with to view can keep score too
		const id = plays.savePlay(vic.id, item.id, game({ players, place: 'Home' }));
		const [play] = plays.itemPlays(vic.id, item.id);
		expect(play.id).toBe(id);
		expect(play.players.map((p) => [p.name, p.score, p.won, p.guest])).toEqual([
			['Daniel', 10, false, false],
			['Erin', 12, true, false],
			['Jo', 5, false, true]
		]);
		const logs = logsOf(item.id);
		expect(logs.map((l) => [l.userId, l.playId, l.date, l.location, l.rating])).toEqual([
			[owner.id, id, '2026-12-01', 'Home', null],
			[erin.id, id, '2026-12-01', 'Home', null]
		]);
		expect(items.getItem(erin.id, item.id)).toMatchObject({
			status: 'played',
			lastLoggedAt: '2026-12-01'
		});
		expect(items.getItem(owner.id, item.id).status).toBe('owned');
	});

	it('saves teams and co-op', () => {
		const { owner, erin, item } = household();
		plays.savePlay(
			owner.id,
			item.id,
			game({
				mode: 'teams',
				teamScores: [3, 8],
				players: [member(owner, 0, 0), member(erin, 0, 1), guest('Jo', 0, 1)]
			})
		);
		plays.savePlay(
			owner.id,
			item.id,
			game({ mode: 'coop', coopWon: true, date: '2026-12-02', players: [member(owner), member(erin)] })
		);
		const [coop, teams] = plays.itemPlays(owner.id, item.id);
		expect(coop).toMatchObject({ coopWon: true, teamScores: [] });
		expect(coop.players.every((p) => p.won && p.score === null)).toBe(true);
		expect(teams.teamScores).toEqual([3, 8]);
		expect(teams.players.map((p) => p.won)).toEqual([false, true, true]);
		expect(logsOf(item.id)).toHaveLength(4);
	});

	it('never makes a second play from a retry', () => {
		const { owner, erin, item } = household();
		const input = game({ players: [member(owner, 1), member(erin, 2)] });
		const first = plays.savePlay(owner.id, item.id, input);
		expect(plays.savePlay(owner.id, item.id, input)).toBe(first);
		expect(plays.itemPlays(owner.id, item.id)).toHaveLength(1);
		expect(logsOf(item.id)).toHaveLength(2);
	});

	it('refuses outsiders, people without the list and bad games', () => {
		const { owner, erin, outsider, item } = household();
		const save = (who: number, over: object) => () => plays.savePlay(who, item.id, game(over));
		expect(save(outsider.id, { players: [member(outsider)] })).toThrow();
		expect(save(owner.id, { players: [member(owner, 1), member(outsider, 2)] })).toThrow();
		expect(save(owner.id, { players: [] })).toThrow();
		// The scores differ, so nothing but the duplicate can be what's wrong
		expect(save(owner.id, { players: [member(owner, 1), member(owner, 2)] })).toThrow(
			expect.objectContaining({ body: { message: 'Someone is picked twice.' } })
		);
		expect(save(owner.id, { players: [guest('Jo', 1), guest('jo', 2)] })).toThrow();
		expect(save(owner.id, { players: [guest('erin', 1), member(erin, 2)] })).toThrow();
		expect(save(owner.id, { players: [guest('x'.repeat(41), 1)] })).toThrow();
		expect(save(owner.id, { players: [member(owner), member(erin)] })).toThrow();
		expect(save(owner.id, { mode: 'coop', players: [member(owner)] })).toThrow();
		expect(save(owner.id, { mode: 'teams', teamScores: [1, 2], players: [member(owner, 0, 0)] })).toThrow();
		expect(plays.itemPlays(owner.id, item.id)).toEqual([]);
		expect(logsOf(item.id)).toEqual([]);

		const movies = createCategoryFromTemplate(owner.id, 'movies');
		const film = items.createItem(owner.id, { categoryId: movies.id, title: 'Clue' });
		expect(() => plays.savePlay(owner.id, film.id, game({ players: [member(owner, 1)] }))).toThrow();
	});

	it('offers the last setup and earlier guests', () => {
		const { owner, list, item } = household();
		const other = items.createItem(owner.id, { categoryId: list.id, title: 'Carcassonne' });
		rawDb()
			.prepare('UPDATE items SET metadata = ? WHERE id = ?')
			.run(JSON.stringify({ facts: [{ label: 'Mechanics', value: 'Cooperative Game' }] }), other.id);
		plays.savePlay(owner.id, item.id, game({ lowWins: true, players: [member(owner, 1), guest('Jo', 2)] }));
		expect(plays.padStart(owner.id, item.id)).toMatchObject({
			last: { mode: 'own', lowWins: true },
			suggested: null,
			guests: ['Jo']
		});
		expect(plays.padStart(owner.id, other.id)).toMatchObject({
			last: null,
			suggested: 'coop',
			guests: ['Jo']
		});
	});
});

it('always keeps the mechanics that set how a game is scored', () => {
	const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'Cooperative Game', 'Team-Based Game'];
	const thing = {
		id: '1',
		type: 'boardgame',
		link: names.map((value) => ({ type: 'boardgamemechanic', id: value, value }))
	};
	expect(normalizeBggThing(thing).facts).toContainEqual({
		label: 'Mechanics',
		value: 'A, B, C, D, Cooperative Game, Team-Based Game'
	});
});

describe('changing a game', () => {
	it('is for whoever saved it, the players and the owner', () => {
		const { owner, erin, vic, outsider, item } = household();
		const id = plays.savePlay(erin.id, item.id, game({ players: [guest('Jo', 1), guest('Al', 2)] }));
		for (const u of [owner, erin]) expect(plays.getEditablePlay(u.id, item.id, id).id).toBe(id);
		expect(() => plays.getEditablePlay(vic.id, item.id, id)).toThrow();
		expect(() => plays.deletePlay(vic.id, item.id, id)).toThrow();
		expect(() => plays.deletePlay(outsider.id, item.id, id)).toThrow();
		expect(plays.itemPlays(vic.id, item.id)[0].canEdit).toBe(false);
		plays.deletePlay(owner.id, item.id, id);
		expect(plays.itemPlays(owner.id, item.id)).toEqual([]);
	});

	it('adds and removes logs, keeping what people added', () => {
		const { owner, erin, vic, item, list } = household();
		const input = game({ players: [member(owner, 5), member(erin, 9)] });
		const id = plays.savePlay(owner.id, item.id, input);
		const erins = logsOf(item.id).find((l) => l.userId === erin.id)!;
		items.updateLog(erin.id, erins.id, { date: erins.date, rating: 80 });
		expect(logsOf(item.id).find((l) => l.id === erins.id)!.playId).toBe(id);

		const next = { ...input, date: '2026-12-05', players: [member(vic, 3), guest('Jo', 1)] };
		plays.savePlay(owner.id, item.id, next, id);
		const logs = logsOf(item.id);
		expect(logs.map((l) => [l.userId, l.playId])).toEqual([
			[erin.id, null],
			[vic.id, id]
		]);
		expect(logs[0].rating).toBe(80);
		expect(items.getItem(owner.id, item.id).lastLoggedAt).toBeNull();

		// Deleting your own log doesn't delete the game, and editing doesn't bring it back
		const vics = logs[1];
		void items.deleteLog(vic.id, vics.id);
		plays.savePlay(owner.id, item.id, next, id);
		expect(logsOf(item.id).map((l) => l.userId)).toEqual([erin.id]);

		// Someone who has lost the list stays in the games they played
		saveShares(owner.id, list.id, [{ userId: vic.id, role: null }]);
		plays.savePlay(owner.id, item.id, { ...next, players: [member(vic, 4), guest('Jo', 1)] }, id);
		expect(plays.itemPlays(owner.id, item.id)[0].players[0].name).toBe('Vic');
	});

	it('takes the logs with it when deleted, unless they have something of their own', () => {
		const { owner, erin, item } = household();
		const id = plays.savePlay(owner.id, item.id, game({ players: [member(owner, 5), member(erin, 9)] }));
		const mine = logsOf(item.id).find((l) => l.userId === owner.id)!;
		items.updateLog(owner.id, mine.id, { date: mine.date, notes: 'Close one' });
		plays.deletePlay(erin.id, item.id, id);
		expect(logsOf(item.id).map((l) => [l.userId, l.playId, l.notes])).toEqual([
			[owner.id, null, 'Close one']
		]);
		expect(items.getItem(erin.id, item.id).lastLoggedAt).toBeNull();
	});
});

describe('everything else that touches logs', () => {
	it('keeps what people wrote sealed, but not the result', () => {
		const { owner, erin, item, list } = household();
		rawDb().prepare('UPDATE categories SET sealed_scores = 1 WHERE id = ?').run(list.id);
		plays.savePlay(owner.id, item.id, game({ players: [member(owner, 5), member(erin, 9)] }));
		const erins = logsOf(item.id).find((l) => l.userId === erin.id)!;
		items.updateLog(erin.id, erins.id, { date: erins.date, rating: 90, notes: 'Secret thoughts' });

		const [play] = plays.itemPlays(owner.id, item.id);
		expect(play.players.map((p) => p.score)).toEqual([5, 9]);
		expect(play.logs.find((l) => l.userId === erin.id)).toMatchObject({
			rating: null,
			notes: null,
			sealed: true
		});
		expect(JSON.stringify(play)).not.toContain('Secret');
		items.showWithoutRating(owner.id, item.id);
		expect(plays.itemPlays(owner.id, item.id)[0].logs.find((l) => l.userId === erin.id)!.rating).toBe(90);
	});

	it('moves games when items are merged', () => {
		const { owner, item, list } = household();
		const dupe = items.createItem(owner.id, { categoryId: list.id, title: 'Azul' });
		plays.savePlay(owner.id, dupe.id, game({ players: [member(owner, 5)] }));
		mergeItems(owner.id, item.id, dupe.id);
		expect(plays.itemPlays(owner.id, item.id)).toHaveLength(1);
		expect(plays.itemPlays(owner.id, item.id)[0].logs).toHaveLength(1);
	});

	it('keeps names when an account is deleted', async () => {
		const { owner, erin, item } = household();
		const id = plays.savePlay(erin.id, item.id, game({ players: [member(owner, 5), member(erin, 9)] }));
		expect((await deleteUser(erin.id)).ok).toBe(true);
		const [play] = plays.itemPlays(owner.id, item.id);
		expect(play.createdBy).toBeNull();
		expect(play.players[1]).toMatchObject({ userId: null, name: 'Erin', guest: false, won: true });
		expect(plays.padStart(owner.id, item.id).guests).toEqual([]);
		// Editing keeps them as they were
		plays.savePlay(
			owner.id,
			item.id,
			game({ players: [member(owner, 5), guest('Erin', 9)], clientId: play.clientId }),
			id
		);
		expect(plays.itemPlays(owner.id, item.id)[0].players[1].guest).toBe(false);
	});

	it('exports the result, and never shows names on a share link', async () => {
		const { owner, erin, item, list } = household();
		plays.savePlay(owner.id, item.id, game({ players: [member(erin, 9), guest('Zelda', 2)] }));
		plays.savePlay(owner.id, item.id, game({ players: [member(owner, 4), guest('Zelda', 2)] }));

		const res = await exportGet({
			locals: { user: { id: erin.id, username: erin.username, displayName: 'Erin' } }
		} as never);
		const out = await res.json();
		const [log] = out.sharedWithMe[0].items[0].logs;
		expect(log.play.players).toEqual([
			{ name: 'Erin', team: null, score: 9, won: true },
			{ name: 'Zelda', team: null, score: 2, won: false }
		]);

		const { token } = links.createShareLink(owner.id, list.id);
		const shared = JSON.stringify([links.viewSharedList(token), links.viewSharedItem(token, item.id)]);
		expect(shared).not.toContain('Zelda');
		expect(shared).not.toContain('Erin');
	});
});
