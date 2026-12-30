import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-price-field-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate, updateCategory, getCategoryById, getFields } =
	await import('./services/categories');
const items = await import('./services/items');
const { getItemDetail } = await import('./services/items/detail');
const { saveShares } = await import('./services/access');
const plays = await import('./services/plays');
const { saveOfflineLog } = await import('./services/offline');
const { searchLocal } = await import('./search/local');
const { parseCustomFields } = await import('$lib/fields');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

function household(template = 'whiskey') {
	const owner = person('Daniel');
	const erin = person('Erin');
	const list = createCategoryFromTemplate(owner.id, template);
	saveShares(owner.id, list.id, [{ userId: erin.id, role: 'edit' }]);
	const item = items.createItem(owner.id, { categoryId: list.id, title: 'Lagavulin 16' });
	return { owner, erin, list, item };
}

const customs = (userId: number, itemId: number) =>
	(
		rawDb()
			.prepare('SELECT custom FROM item_logs WHERE user_id = ? AND item_id = ? ORDER BY id')
			.all(userId, itemId) as { custom: string }[]
	).map((r) => JSON.parse(r.custom));

describe('what someone paid is theirs alone', () => {
	it('is not in another member’s history or search, sealed or not', () => {
		const h = household();
		const seal = (on: boolean) =>
			updateCategory(h.owner.id, h.list.id, {
				name: h.list.name,
				icon: h.list.icon,
				color: h.list.color,
				statuses: h.list.statuses,
				providerKinds: h.list.providerKinds,
				sealedScores: on
			});
		items.addLog(
			h.erin.id,
			h.item.id,
			{ date: '2026-10-01', rating: 80, custom: { nose: 'kippers', price_paid: 4242, price_paid_log: 5353 } },
			h.list.statuses
		);
		for (const sealed of [true, false]) {
			seal(sealed);
			const erin = getItemDetail(h.owner.id, h.item.id).members.find((m) => m.userId === h.erin.id)!;
			expect(erin.logs[0].custom).toEqual(sealed ? {} : { nose: 'kippers' });
			expect(JSON.stringify(erin)).not.toMatch(/4242|5353|price_paid/);
			// Never indexed, so it can't make the item findable
			expect(searchLocal(h.owner.id, '4242')).toHaveLength(0);
			expect(searchLocal(h.owner.id, '5353')).toHaveLength(0);
		}
		expect(searchLocal(h.owner.id, 'kippers')).toHaveLength(1);
		// Their own is still there for them
		expect(customs(h.erin.id, h.item.id)[0].price_paid).toBe(4242);
	});

	it('does not count as writing to seal', () => {
		const h = household();
		updateCategory(h.owner.id, h.list.id, {
			name: h.list.name,
			icon: h.list.icon,
			color: h.list.color,
			statuses: h.list.statuses,
			providerKinds: h.list.providerKinds,
			sealedScores: true
		});
		items.addLog(h.erin.id, h.item.id, { date: '2026-10-01', custom: { price_paid: 9 } }, h.list.statuses);
		const erin = getItemDetail(h.owner.id, h.item.id).members.find((m) => m.userId === h.erin.id)!;
		expect(erin.logs[0]).toMatchObject({ sealed: false, custom: {} });
	});

	it('stays off other people’s game cards, and keeps the log when they leave the game', () => {
		const h = household('board-games');
		const game = {
			clientId: 'price-game-0001',
			date: '2026-10-01',
			place: null,
			mode: 'own' as const,
			lowWins: false,
			coopWon: null,
			players: [
				{ userId: h.owner.id, name: '', score: 1, team: null },
				{ userId: h.erin.id, name: '', score: 2, team: null }
			],
			teamScores: [],
			picked: []
		};
		const play = plays.savePlay(h.owner.id, h.item.id, game);
		const erinLog = rawDb().prepare('SELECT id FROM item_logs WHERE user_id = ?').get(h.erin.id) as {
			id: number;
		};
		items.updateLog(h.erin.id, erinLog.id, { date: '2026-10-01', custom: { price_paid: 0 } });
		const seen = (viewer: number) =>
			plays.itemPlays(viewer, h.item.id)[0].logs.find((l) => l.userId === h.erin.id)!.custom;
		expect(seen(h.owner.id)).toEqual({});
		expect(seen(h.erin.id)).toEqual({ price_paid: 0 });

		plays.deletePlay(h.owner.id, h.item.id, play);
		expect(customs(h.erin.id, h.item.id)).toEqual([{ price_paid: 0 }]);
		expect(customs(h.owner.id, h.item.id)).toEqual([]);
	});
});

describe('logs queued by an older version', () => {
	const send = (userId: number, itemId: number, extra: object) =>
		saveOfflineLog(userId, { id: `phone-${++n}-abcdefgh`, itemId, date: '2026-10-01', ...extra });

	it('puts the price in the list’s field, unless the entry already has one', () => {
		const h = household();
		send(h.owner.id, h.item.id, { price: 12.5 });
		send(h.owner.id, h.item.id, { price: 12.5, custom: { lf_price_paid: ['14,50'] } });
		expect(customs(h.owner.id, h.item.id)).toEqual([{ price_paid: 12.5 }, { price_paid: 14.5 }]);
	});

	it('keeps the log when the list has no price field', () => {
		const h = household('movies');
		expect(send(h.owner.id, h.item.id, { price: 12.5 }).status).toBe('saved');
		expect(customs(h.owner.id, h.item.id)).toEqual([{}]);
	});

	it('finds the field under its other key', () => {
		const h = household('movies');
		db()
			.insert(schema.fieldDefinitions)
			.values({
				categoryId: h.list.id,
				scope: 'log',
				key: 'price_paid_log',
				label: 'Price paid',
				type: 'number',
				sortOrder: 9
			})
			.run();
		send(h.owner.id, h.item.id, { price: 3 });
		expect(customs(h.owner.id, h.item.id)).toEqual([{ price_paid_log: 3 }]);
	});
});

describe('Price paid as an ordinary field', () => {
	it('is on new tasting and concert lists only', () => {
		const u = person('Daniel');
		const has = (t: string) =>
			getFields(createCategoryFromTemplate(u.id, t).id).some((f) => f.key === 'price_paid');
		for (const t of ['whiskey', 'wine', 'cheese', 'hot-sauces', 'concerts']) expect(has(t)).toBe(true);
		for (const t of ['movies', 'tv-shows', 'video-games', 'board-games', 'books', 'albums', 'cats'])
			expect(has(t)).toBe(false);
	});

	it('takes a decimal comma, and no other new shapes of number', () => {
		const h = household();
		const defs = getCategoryById(h.owner.id, h.list.id).logFields;
		const parse = (v: string) => {
			const form = new FormData();
			form.set('lf_price_paid', v);
			return parseCustomFields(defs, form, 'lf_');
		};
		expect(parse('12,50').values).toEqual({ price_paid: 12.5 });
		expect(parse(' 12.5 ').values).toEqual({ price_paid: 12.5 });
		expect(parse('0').values).toEqual({ price_paid: 0 });
		for (const bad of ['1,000', '1.234,50', '12,', 'free']) expect(parse(bad).error).toBeTruthy();
	});
});
