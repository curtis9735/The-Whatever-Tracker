// "Who else played?": what the app and its API pass each other. Client-safe.

/** `ok`, or what stops us asking setlist.fm */
export type NightStatus = 'ok' | 'off' | 'no-venue' | 'ambiguous';

/** Someone else who played the same venue that day */
export interface NightAct {
	/** setlist.fm setlist ID (the fullest one when they played twice) */
	id: string;
	name: string;
	mbid: string | null;
	songs: number;
	/** Already an artist in this list */
	inList: boolean;
}

export interface NightLookup {
	status: NightStatus;
	acts: NightAct[];
	/** Acts left out because the viewer already has a show for them that day */
	saved: number;
	/** The viewer may add artists that aren't in the list yet */
	canEdit: boolean;
	/** setlist.fm had more than we read */
	capped: boolean;
}

export interface NightAdded {
	added: { itemId: number; name: string }[];
	failed: { id: string; name: string; message: string }[];
}

export const NIGHT_MAX_ADD = 50;
