import { rawDb } from '../../db';
import { foldName } from '../../providers/artist-images';
import type { Scrobble } from '../../providers/lastfm';
import { localDay } from '../items';
import type { ListCtx, RunCache, Work } from './shared';
import { albumFinder, linkAndWrite, recountAlbums } from './link';

export type PlaySource = 'lastfm' | 'listenbrainz' | 'plex';

/**
 * Spotify reports one listen to last.fm and to ListenBrainz with timestamps a little apart. A play whose
 * track was already stored from the OTHER source this close in time is the same listen.
 */
export const SAME_LISTEN_S = 120;

/**
 * Stores plays and everything they cause: the album rows, the day logs and the recounts. The caller runs
 * it inside its transaction (together with whatever cursor it moves). Plays already stored are ignored
 * (the primary key), so re-running a window is harmless; plays without an album are skipped; a play
 * whose track the other source stored within SAME_LISTEN_S seconds is the same listen and is skipped.
 * Two plays of one source close together are real repeats and both stay.
 *
 * `username` is the last.fm name written on new album rows (null for other sources: it only lets a
 * different last.fm name be refused after "Stop syncing"). `ctx` is the list albums go to (null: none).
 * `skipped` counts every play that wasn't added.
 */
export function storePlays(
	userId: number,
	plays: Scrobble[],
	opts: { source: PlaySource; username: string | null; ctx: ListCtx | null; run?: RunCache }
): { inserted: number; skipped: number } {
	const sqlite = rawDb();
	const albums = albumFinder(userId, opts.username);
	const insertPlay = sqlite.prepare(
		'INSERT OR IGNORE INTO lastfm_scrobbles (user_id, uts, track_key, album_id, date, track, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
	);
	// A play seen again fills in the name it lacks; one that has a name keeps it. Counts never change.
	const nameIt = sqlite.prepare(
		'UPDATE lastfm_scrobbles SET track = ? WHERE user_id = ? AND uts = ? AND track_key = ? AND track IS NULL'
	);
	// The key starts with the time, so this reads a handful of rows around it
	const near = sqlite.prepare(
		'SELECT uts, source FROM lastfm_scrobbles WHERE user_id = ? AND uts BETWEEN ? AND ? AND track_key = ?'
	);
	const work: Work = new Map();
	let inserted = 0;
	for (const p of plays) {
		if (!p.album || !p.artist) continue;
		const date = localDay(p.uts * 1000);
		const trackKey = `${foldName(p.artist)}|${foldName(p.track)}`;
		const name = p.track.trim() || null;
		const close = near.all(userId, p.uts - SAME_LISTEN_S, p.uts + SAME_LISTEN_S, trackKey) as {
			uts: number;
			source: string;
		}[];
		// The exact same play is handled by the key below; another source's play nearby is the same listen
		if (!close.some((c) => c.uts === p.uts) && close.some((c) => c.source !== opts.source)) continue;
		const known = albums.find(p);
		const row = known ?? albums.create(p);
		const albumId = row.id;
		const r = insertPlay.run(userId, p.uts, trackKey, albumId, date, name, opts.source);
		if (!r.changes) {
			if (name) nameIt.run(name, userId, p.uts, trackKey);
			// Already stored (an overlap re-read, maybe under another album name): leave no empty album behind
			if (!known) albums.discard(p, row);
			continue;
		}
		if (known) albums.fill(row, p);
		inserted++;
		const days = work.get(albumId);
		if (days instanceof Set) days.add(date);
		else work.set(albumId, new Set([date]));
	}
	if (opts.ctx) linkAndWrite(userId, opts.ctx, work, opts.run);
	else recountAlbums(work.keys());
	return { inserted, skipped: plays.length - inserted };
}
