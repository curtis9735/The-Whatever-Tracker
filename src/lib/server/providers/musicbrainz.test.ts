import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { musicbrainz, setMusicbrainzMinInterval } from './musicbrainz';

const busy = () => new Response('{"error":"busy"}', { status: 503, headers: { 'Retry-After': '1' } });

describe('MusicBrainz being busy', () => {
	beforeEach(() => setMusicbrainzMinInterval(0));
	afterEach(() => {
		setMusicbrainzMinInterval(1100);
		vi.unstubAllGlobals();
	});

	it('asks again until it answers', async () => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(busy())
			.mockResolvedValueOnce(busy())
			.mockResolvedValueOnce(Response.json({ name: 'Radiohead' }));
		vi.stubGlobal('fetch', fetch);
		await musicbrainz.test();
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('gives up after five tries, with a plain message', async () => {
		const fetch = vi.fn(async () => busy());
		vi.stubGlobal('fetch', fetch);
		await expect(musicbrainz.test()).rejects.toThrow('MusicBrainz is busy right now');
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	it('does not repeat other failures', async () => {
		const fetch = vi.fn(async () => new Response('', { status: 404 }));
		vi.stubGlobal('fetch', fetch);
		await expect(musicbrainz.test()).rejects.toMatchObject({ code: 'notfound' });
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
