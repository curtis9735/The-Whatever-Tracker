// Pure helpers for the item page: the comparison card's columns and the merged history

import { roundGap } from '$lib/compare';
import { episodeCode } from '$lib/episodes';
import { formatLength, timeLeft } from '$lib/watching';
import { toDisplay } from '$lib/ratings';
import type { MetadataFact } from '$lib/types';
import type { PageData } from './$types';

export type Member = PageData['members'][number];
export type Watching = NonNullable<Member['watching']>;
type Status = { key: string; label: string };

export type Person = {
	key: string;
	userId: number | null;
	name: string;
	status: string | null;
	rating: number | null;
	favorite: boolean;
	logCount: number;
	/** What they thought is sealed from the viewer */
	sealed?: boolean;
	/** They have a rating, sealed or not */
	rated?: boolean;
};

export type HistoryChip = { key: string; label: string };

export type Entry =
	| {
			key: string;
			mine: true;
			name: string;
			date: string;
			id: number;
			log: PageData['logs'][number];
			own: number;
	  }
	| {
			key: string;
			mine: false;
			name: string;
			date: string;
			id: number;
			log: Member['logs'][number];
			own: number;
	  };

export const isUrl = (s: string) => /^https?:\/\//.test(s);

export const statusLabelOf = (statuses: Status[], key: string | null) =>
	key ? (statuses.find((s) => s.key === key)?.label ?? key) : null;

/** One column per person: the viewer first, then everyone else on the list (tracked or not) */
export function buildPeople(
	item: { status: string | null; rating: number | null; favorite: boolean | number },
	ownLogCount: number,
	members: Member[]
): Person[] {
	return [
		{
			key: 'me',
			userId: null,
			name: 'You',
			status: item.status,
			rating: item.rating,
			favorite: !!item.favorite,
			logCount: ownLogCount
		},
		...members.map((m) => ({
			key: String(m.userId),
			userId: m.userId as number | null,
			name: m.name,
			status: m.status,
			rating: m.rating,
			favorite: m.favorite,
			logCount: m.logCount,
			sealed: m.sealed,
			rated: m.rated
		}))
	];
}

/** Exactly two people with ratings: how far apart they are, in points out of 10 */
export function ratingGap(people: Person[]) {
	const [a, b] = people;
	if (people.length !== 2 || a.rating === null || b.rating === null) return null;
	return roundGap(Math.abs(toDisplay(a.rating)! - toDisplay(b.rating)!));
}

export function personLine(statuses: Status[], p: Person) {
	const logs = `${p.logCount} ${p.logCount === 1 ? 'log' : 'logs'}`;
	if (p.sealed) return [p.rated && 'Rated it', p.logCount > 0 && logs].filter(Boolean).join(' · ');
	const label = statusLabelOf(statuses, p.status);
	if (!label && p.logCount === 0) return 'Not tried yet';
	return [label, logs].filter(Boolean).join(' · ');
}

const nameList = (names: string[]) =>
	names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** Under the comparison: who has something sealed, or null when nobody does */
export function sealedSentence(people: Person[]) {
	const sealed = people.filter((p) => p.sealed);
	if (!sealed.length) return null;
	const say = (who: Person[], did: string) =>
		who.length
			? `${nameList(who.map((p) => p.name))} ${who.length === 1 ? 'has' : 'have'} ${did} this.`
			: null;
	return [
		say(
			sealed.filter((p) => p.rated),
			'rated'
		),
		say(
			sealed.filter((p) => !p.rated),
			'written about'
		),
		'Rate it to see what they thought.'
	]
		.filter(Boolean)
		.join(' ');
}

export const stillWatching = (w: Watching | null, now: number) =>
	!!w && (w.pausedAt !== null || w.endsAt > now);

export function watchingNow(w: Watching, now: number) {
	const code = w.season !== null && w.episode !== null ? episodeCode(w.season, w.episode) : null;
	const when = w.pausedAt !== null ? 'Paused' : `${formatLength(timeLeft(w, now))} left`;
	return ['Watching now', code, when].filter(Boolean).join(' · ');
}

export function watchedLine(m: Member) {
	const n = m.episodesWatched;
	const upTo = m.furthest ? ` · up to ${episodeCode(m.furthest.season, m.furthest.episode)}` : '';
	return `Watched ${n} ${n === 1 ? 'episode' : 'episodes'}${upTo}`;
}

/** Members worth a line under the comparison: watching now, episodes watched, or plays */
export function selectExtras(members: Member[], tracked: boolean, now: number) {
	return members.filter(
		(m) => stillWatching(m.watching, now) || (tracked && m.episodesWatched > 0) || m.plays > 0
	);
}

/** History filter chips: everyone | me | <userId> */
export function buildHistoryChips(members: Member[], played = new Set<number>()): HistoryChip[] {
	return [
		{ key: 'everyone', label: 'Everyone' },
		{ key: 'me', label: 'You' },
		...members
			.filter((m) => m.logs.length || played.has(m.userId))
			.map((m) => ({ key: String(m.userId), label: m.name }))
	];
}

export function resolveHistoryFilter(chips: HistoryChip[], param: string) {
	return chips.some((c) => c.key === param) ? param : 'everyone';
}

/** The viewer's logs and everyone else's, newest first (same day: latest added first) */
export function buildEntries(
	logs: PageData['logs'],
	members: Member[],
	shared: boolean,
	filter: string
): Entry[] {
	const all: Entry[] = [];
	if (!shared || filter === 'everyone' || filter === 'me') {
		logs.forEach((log, own) =>
			all.push({ key: `me-${log.id}`, mine: true, name: 'You', date: log.date, id: log.id, log, own })
		);
	}
	if (shared && filter !== 'me') {
		for (const m of members) {
			if (filter !== 'everyone' && filter !== String(m.userId)) continue;
			for (const log of m.logs) {
				all.push({
					key: `${m.userId}-${log.id}`,
					mine: false,
					name: m.name,
					date: log.date,
					id: log.id,
					log,
					own: -1
				});
			}
		}
	}
	return all.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
}

export type PlayEntry = { key: string; date: string; play: PageData['plays'][number] };

/** A game night shows once, in place of the logs it made for each person */
export function mergePlays(
	entries: Entry[],
	plays: PageData['plays'],
	filter: string,
	meId: number
): (Entry | PlayEntry)[] {
	const ids = new Set(plays.map((p) => p.id));
	const who = filter === 'me' ? meId : Number(filter);
	const games: (Entry | PlayEntry)[] = plays
		.filter((p) => filter === 'everyone' || p.players.some((x) => x.userId === who))
		.map((play) => ({ key: `play-${play.id}`, date: play.date, play }));
	const logs = entries.filter((e) => e.log.playId === null || !ids.has(e.log.playId));
	// Stable: on the same day games come first, each kind in its own order
	return games.concat(logs).sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
}

type Play = PageData['plays'][number];

/** Where someone says they were, when it isn't the game's place */
export function ownPlace(log: Play['logs'][number], play: Pick<Play, 'place'>): string | null {
	return log.location && log.location !== play.place ? log.location : null;
}

/** The logs on a game card with something of their own to show */
export function writtenLogs(play: Pick<Play, 'logs' | 'place'>, logFields: PageData['logFields']) {
	return play.logs.filter(
		(l) =>
			l.sealed ||
			l.rating !== null ||
			l.notes ||
			l.images.length ||
			l.price !== null ||
			ownPlace(l, play) ||
			logFields.some((f) => l.custom[f.key] !== undefined && l.custom[f.key] !== '')
	);
}

export function cappedHints(members: Member[], filter: string) {
	return members
		.filter((m) => m.logCount > m.logs.length)
		.filter((m) => filter === 'everyone' || filter === String(m.userId))
		.map((m) => `${m.name}: the latest ${m.logs.length} of ${m.logCount}.`);
}

/** What the item's stored metadata holds */
export type ItemMeta = {
	genres?: string[];
	providerDescription?: string | null;
	facts?: MetadataFact[];
	url?: string;
	year?: string;
} | null;
