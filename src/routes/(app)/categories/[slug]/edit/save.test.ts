import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-list-save-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('$lib/server/db');
const { createCategoryFromTemplate, getCategoryById, updateCategory } =
	await import('$lib/server/services/categories');
const { saveShares } = await import('$lib/server/services/access');
const { cleanDefaultView } = await import('$lib/server/services/concerts');
const { actions } = await import('./+page.server');

let n = 0;
const user = () =>
	db()
		.insert(schema.users)
		.values({ username: `u${++n}`, displayName: `U${n}`, passwordHash: 'x' })
		.returning()
		.get();

function list({ shared = false } = {}) {
	const owner = user();
	const category = createCategoryFromTemplate(owner.id, 'whiskey');
	if (shared) saveShares(owner.id, category.id, [{ userId: user().id, role: 'view' }]);
	const read = () => getCategoryById(owner.id, category.id).category;
	return { owner, category, read };
}

/** Sends the settings form as the page would, with some values changed. Returns the refusal, if any. */
async function save(h: ReturnType<typeof list>, changes: Record<string, string> = {}) {
	const c = h.read();
	const form = new FormData();
	const values = {
		name: c.name,
		icon: c.icon,
		color: c.color,
		statuses_json: JSON.stringify(c.statuses),
		fields_json: '[]',
		defaultView: c.defaultView,
		...changes
	};
	for (const [k, v] of Object.entries(values)) form.set(k, v);
	const event = {
		request: new Request('http://test.local/', { method: 'POST', body: form }),
		locals: { user: h.owner },
		params: { slug: c.slug }
	};
	try {
		return await actions.save(event as unknown as Parameters<typeof actions.save>[0]);
	} catch (e) {
		// A successful save redirects back to the page
		if ((e as { status?: number }).status === 303) return null;
		throw e;
	}
}

describe('saving list settings', () => {
	it('refuses a status whose name was cleared, and keeps it', async () => {
		const h = list();
		const before = h.read().statuses;
		const statuses = before.map((s, i) => (i === 1 ? { ...s, label: '  ' } : s));
		const result = await save(h, { statuses_json: JSON.stringify(statuses) });
		expect(result).toMatchObject({ status: 400, data: { message: 'Every status needs a name.' } });
		expect(h.read().statuses).toEqual(before);
	});

	it('keeps Compare as the default view when the same save turns Compare on', async () => {
		const h = list({ shared: true });
		updateCategory(h.owner.id, h.category.id, { ...h.read(), compareEnabled: false });
		await save(h, { compare_setting: '1', compareEnabled: 'on', defaultView: 'compare' });
		expect(h.read()).toMatchObject({ compareEnabled: true, defaultView: 'compare' });
	});

	it('ignores Compare as the default view when the same save turns Compare off', async () => {
		const h = list({ shared: true });
		await save(h, { compare_setting: '1', defaultView: 'compare' });
		expect(h.read().compareEnabled).toBe(false);
		expect(h.read().defaultView).not.toBe('compare');
	});

	it('does not make Compare the default on a list nobody else has', async () => {
		const h = list();
		await save(h, { compare_setting: '1', compareEnabled: 'on', defaultView: 'compare' });
		expect(h.read().defaultView).not.toBe('compare');
		expect(cleanDefaultView(h.owner.id, h.category.id, 'compare', true)).toBeUndefined();
	});
});
