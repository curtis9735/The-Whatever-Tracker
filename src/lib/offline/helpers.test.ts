import { describe, expect, it } from 'vitest';
import {
	entryFromForm,
	searchCatalog,
	syncNotice,
	syncQueue,
	todayLocal,
	unsavedNote,
	unsavedParts,
	type CatalogItem,
	type QueuedLog
} from './helpers';

const catalog: CatalogItem[] = [
	{ id: 1, title: 'Lagavulin 16', listId: 1, listName: 'Whiskey' },
	{ id: 2, title: 'The Lagavulin Story', listId: 2, listName: 'Books' },
	{ id: 3, title: 'Amélie', listId: 3, listName: 'Movies' },
	{ id: 4, title: 'Alien', listId: 3, listName: 'Movies' }
];

describe('searchCatalog', () => {
	it('matches every word against title and list name, titles starting with the text first', () => {
		expect(searchCatalog(catalog, 'lagavulin').map((i) => i.id)).toEqual([1, 2]);
		expect(searchCatalog(catalog, 'movies al').map((i) => i.id)).toEqual([4]);
		expect(searchCatalog(catalog, '  ')).toEqual([]);
		expect(searchCatalog(catalog, 'zzz')).toEqual([]);
	});
	it('ignores accents and case', () => {
		expect(searchCatalog(catalog, 'AMELIE').map((i) => i.id)).toEqual([3]);
	});
	it('caps the number of hits', () => {
		expect(searchCatalog(catalog, 'a', 2)).toHaveLength(2);
	});
});

describe('entryFromForm', () => {
	const form = (o: Record<string, string>) => {
		const f = new FormData();
		for (const [k, v] of Object.entries(o)) f.set(k, v);
		return f;
	};
	it('reads the log form fields', () => {
		expect(
			entryFromForm(
				form({
					log_date: '2026-10-01',
					log_rating: '7',
					log_notes: ' great ',
					log_location: 'Home',
					log_price: '12,5'
				})
			)
		).toEqual({ date: '2026-10-01', rating: 7, notes: 'great', location: 'Home', price: 12.5 });
	});
	it('falls back to today, and leaves empty fields out', () => {
		expect(entryFromForm(form({ log_date: 'nope', log_rating: '' }), '2026-01-02')).toEqual({
			date: '2026-01-02',
			rating: null,
			notes: null,
			location: null,
			price: null
		});
	});
	it('keeps the rating between 1 and 10 and ignores a price that is not a number', () => {
		const e = entryFromForm(form({ log_rating: '99', log_price: 'free' }));
		expect(e.rating).toBe(10);
		expect(e.price).toBeNull();
	});
});

describe('unsavedParts', () => {
	it('lists what a log form has that is not kept offline', () => {
		const f = new FormData();
		f.set('log_season', '1');
		f.set('log_external', '{"setlist":{}}');
		f.append('logimg_files', new File(['x'], 'a.jpg'));
		expect(unsavedParts(f)).toEqual(['photos', 'the episode', 'the setlist']);
		expect(unsavedNote(unsavedParts(f))).toBe(
			" Photos, the episode and the setlist can't be saved offline, so add them later."
		);
		expect(unsavedParts(new FormData())).toEqual([]);
		expect(unsavedNote([])).toBe('');
	});
});

it('todayLocal uses the phone calendar day', () => {
	expect(todayLocal(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});

const q = (id: string, createdAt: number): QueuedLog => ({
	id,
	userId: 1,
	createdAt,
	itemId: 1,
	label: 'x',
	listName: null,
	date: '2026-10-01',
	rating: null,
	notes: null,
	location: null,
	price: null
});

function run(entries: QueuedLog[], statuses: Record<string, number | 'network'>) {
	const left = new Map(entries.map((e) => [e.id, e]));
	const order: string[] = [];
	const result = syncQueue({
		list: async () => [...left.values()],
		remove: async (id) => void left.delete(id),
		send: async (e) => {
			order.push(e.id);
			const s = statuses[e.id] ?? 200;
			if (s === 'network') throw new TypeError('Failed to fetch');
			return s;
		}
	});
	return { result, left, order };
}

describe('syncQueue', () => {
	it('sends oldest first and removes what was sent', async () => {
		const r = run([q('b', 2), q('a', 1)], {});
		const res = await r.result;
		expect(r.order).toEqual(['a', 'b']);
		expect(res).toMatchObject({ sent: 2, waiting: 0, signIn: 0 });
		expect(r.left.size).toBe(0);
		expect(syncNotice(res)).toEqual({ tone: 'ok', text: 'Sent 2 logs saved offline.' });
	});
	it('keeps everything when the server cannot be reached', async () => {
		const r = run([q('a', 1), q('b', 2)], { a: 'network' });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 0, waiting: 2 });
		expect(r.left.size).toBe(2);
		expect(syncNotice(res)).toBeNull();
	});
	it('keeps the queue and asks to sign in on a 401', async () => {
		const r = run([q('a', 1), q('b', 2), q('c', 3)], { b: 401 });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 1, signIn: 2, waiting: 2 });
		expect([...r.left.keys()]).toEqual(['b', 'c']);
		expect(syncNotice(res)).toEqual({ tone: 'warn', text: 'Sign in to send 2 waiting logs', signIn: true });
	});
	it('drops entries whose item is gone or access was lost, and carries on', async () => {
		const r = run([q('a', 1), q('b', 2), q('c', 3)], { a: 404, b: 403 });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 1, waiting: 0 });
		expect(res.dropped.map((d) => d.entry.id)).toEqual(['a', 'b']);
		expect(r.left.size).toBe(0);
		expect(syncNotice(res)?.text).toBe(
			"Sent 1 log saved offline. 2 logs saved offline couldn't be sent: the item is gone or isn't shared with you any more."
		);
	});
	it('keeps entries on a server error and stops', async () => {
		const r = run([q('a', 1), q('b', 2)], { a: 500 });
		const res = await r.result;
		expect(r.order).toEqual(['a']);
		expect(res).toMatchObject({ sent: 0, waiting: 2, signIn: 0 });
	});
	it('says nothing when there was nothing to send', async () => {
		expect(syncNotice(await run([], {}).result)).toBeNull();
	});
});
