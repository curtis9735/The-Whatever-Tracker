import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/services/provider-items', () => ({
	addFromProvider: async () => ({ id: 1, created: true })
}));
vi.mock('$lib/server/services/categories', () => ({ findCategoryForKind: () => undefined }));

const { POST } = await import('../../routes/api/items/from-provider/+server');

const add = (id: string) =>
	POST({
		locals: { user: { id: 1 } },
		request: new Request('http://localhost/api/items/from-provider', {
			method: 'POST',
			body: JSON.stringify({
				provider: 'lastfm',
				kind: 'album',
				id,
				categoryId: 1,
				status: null,
				rating: null,
				logDate: null
			})
		})
	} as unknown as Parameters<typeof POST>[0]);

describe('adding from a provider', () => {
	it('takes the long ids last.fm albums have, up to 400 characters', async () => {
		expect((await add('a'.repeat(400))).status).toBe(201);
		await expect(add('a'.repeat(401))).rejects.toMatchObject({ status: 400 });
	});
});
