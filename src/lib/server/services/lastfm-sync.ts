/*
 * Listening history from last.fm: the public API, split by concern in ./lastfm/ (account, view, link,
 * sync, enrich, delete, scheduler; shared types and helpers in shared.ts, window-job starters in jobs.ts).
 */
export { LastfmUserError, NOT_SET_UP, newRunCache } from './lastfm/shared';
export type { RunCache, CursorPatch } from './lastfm/shared';
export { getLastfmAccount, lastfmTargetLists } from './lastfm/view';
export type { LastfmErrorCode, LastfmAccountView, LastfmTargetList } from './lastfm/view';
export {
	hasPlaysInCategory,
	hasImportedListening,
	connectLastfm,
	updateLastfmSettings,
	requestSync,
	disconnectLastfm,
	resetLastfmAuthErrors,
	readdRemovedAlbums
} from './lastfm/account';
export { previewDeleteImported, deleteImportedListening } from './lastfm/delete';
export type { DeleteResult } from './lastfm/delete';
export { applyScrobbles, retryDelay, runPage } from './lastfm/sync';
export { enrichNext, tracklistNext } from './lastfm/enrich';
export { backfillsRunning, lastfmTick, startLastfmScheduler, kickLastfm } from './lastfm/scheduler';
