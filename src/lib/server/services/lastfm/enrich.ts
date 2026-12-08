import { rawDb } from '../../db';
import { lastfm } from '../../providers/lastfm';
import { ProviderError } from '../../providers/util';
import { reindexItem } from '../../search/local';
import type { AlbumTrack } from '$lib/types';

/** Failures that say "try later" rather than "this album can't be looked up" */
const TEMPORARY = new Set(['auth', 'rate', 'unreachable', 'private']);

/**
 * Fills in one imported album's details from last.fm (genres, description, facts, a cover when it has
 * none) and marks it done. An album last.fm doesn't know is marked done too, so it isn't asked for again;
 * a temporary failure leaves it for a later pass. Returns true when it handled an album (call again),
 * false when there is nothing left or last.fm can't be reached right now.
 */
export async function enrichNext(signal?: AbortSignal): Promise<boolean> {
	const sqlite = rawDb();
	const row = sqlite
		.prepare(
			`SELECT id, user_id AS ownerId, provider_id AS pid, description, cover_image_id AS cover, metadata
			 FROM items WHERE provider = 'lastfm' AND provider_kind = 'album'
			 AND json_extract(metadata, '$.enriched') = 0 ORDER BY id LIMIT 1`
		)
		.get() as
		| {
				id: number;
				ownerId: number;
				pid: string;
				description: string | null;
				cover: number | null;
				metadata: string;
		  }
		| undefined;
	if (!row) {
		sqlite
			.prepare(
				'UPDATE lastfm_accounts SET enriched_at = ? WHERE enriched_at IS NULL AND backfilled_at IS NOT NULL'
			)
			.run(Date.now());
		return false;
	}
	const meta = JSON.parse(row.metadata) as {
		genres?: string[];
		facts?: { label: string; value: string }[];
		imageUrl?: string | null;
		url?: string | null;
		tracks?: unknown;
		[k: string]: unknown;
	};

	let d: Awaited<ReturnType<typeof lastfm.details>> | null = null;
	try {
		d = await lastfm.details('album', row.pid, signal);
	} catch (e) {
		if (signal?.aborted || (e instanceof ProviderError && TEMPORARY.has(e.code))) return false;
		// last.fm doesn't know this album (or never will), or its answer can't be read: it is done, so it
		// isn't asked for again and the queue moves on
		if (!(e instanceof ProviderError)) console.warn(`[lastfm] details for item ${row.id} failed`, e);
	}

	sqlite.transaction(() => {
		if (!d) {
			sqlite
				.prepare(
					`UPDATE items SET metadata = json_set(metadata, '$.enriched', json('true'),
						'$.tracks', json(COALESCE(json_extract(metadata, '$.tracks'), '[]'))) WHERE id = ?`
				)
				.run(row.id);
			return;
		}
		const genres = [...new Set([...(meta.genres ?? []), ...(d.genres ?? [])])];
		const facts = [...(meta.facts ?? [])];
		for (const f of d.facts) if (!facts.some((x) => x.label === f.label)) facts.push(f);
		const art = d.largeImageUrl ?? d.imageUrl ?? null;
		const description = row.description || d.description || null;
		sqlite.prepare('UPDATE items SET metadata = ?, description = ? WHERE id = ?').run(
			JSON.stringify({
				...meta,
				// What the fill-in wrote, so deleting the import can tell it from a description typed by hand
				...(!row.description && d.description ? { importedDescription: d.description } : {}),
				genres,
				facts,
				imageUrl: meta.imageUrl ?? art,
				// A tracklist that is already there stays
				tracks: meta.tracks ?? d.tracks ?? [],
				url: meta.url ?? d.url ?? null,
				enriched: true,
				fetchedAt: new Date().toISOString()
			}),
			description,
			row.id
		);
		if (!row.cover && art) {
			const img = sqlite
				.prepare(
					`INSERT INTO images (user_id, item_id, kind, source_url, sort_order, created_at)
					 VALUES (?, ?, 'url_link', ?, 0, ?) RETURNING id`
				)
				.get(row.ownerId, row.id, art, Date.now()) as { id: number };
			sqlite.prepare('UPDATE items SET cover_image_id = ? WHERE id = ?').run(img.id, row.id);
		}
	})();
	reindexItem(row.id);
	return true;
}

/**
 * The low-priority pass after the details: albums that were filled in (or added from search) before
 * tracklists were kept get theirs. Only the tracklist is written, so nothing else on the item is touched
 * and a tracklist that appeared meanwhile is never overwritten. An album last.fm can't give a tracklist
 * for gets an empty one, so it isn't asked for again. Returns true when it handled an album.
 */
export async function tracklistNext(signal?: AbortSignal): Promise<boolean> {
	const sqlite = rawDb();
	const row = sqlite
		.prepare(
			`SELECT id, provider_id AS pid FROM items
			 WHERE provider = 'lastfm' AND provider_kind = 'album' AND json_extract(metadata, '$.enriched') = 1
			 AND json_extract(metadata, '$.tracks') IS NULL ORDER BY id LIMIT 1`
		)
		.get() as { id: number; pid: string } | undefined;
	if (!row) return false;
	let tracks: AlbumTrack[] = [];
	try {
		tracks = (await lastfm.details('album', row.pid, signal)).tracks ?? [];
	} catch (e) {
		if (signal?.aborted || (e instanceof ProviderError && TEMPORARY.has(e.code))) return false;
		if (!(e instanceof ProviderError)) console.warn(`[lastfm] tracklist for item ${row.id} failed`, e);
	}
	sqlite
		.prepare(
			`UPDATE items SET metadata = json_set(metadata, '$.tracks', json(?))
			 WHERE id = ? AND json_extract(metadata, '$.tracks') IS NULL`
		)
		.run(JSON.stringify(tracks), row.id);
	return true;
}
