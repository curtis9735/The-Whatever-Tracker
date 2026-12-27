import { describe, expect, it } from 'vitest';
import {
	CATEGORY_COLORS,
	KINDS,
	KIND_BY_KEY,
	LOG_SOURCES,
	canLookUp,
	categoryColor,
	categoryInk,
	categoryTint,
	categoryVars,
	keepHiddenKinds,
	lookupKinds
} from './kinds';
import { TEMPLATES, TEMPLATE_BY_KEY } from './server/templates';

describe('hidden MusicBrainz kinds', () => {
	it('are hidden but still known, so existing lists keep working', () => {
		const hidden = KINDS.filter((k) => k.hidden).map((k) => k.key);
		expect(hidden.sort()).toEqual(['musicbrainz:album', 'musicbrainz:artist']);
		expect(KIND_BY_KEY.has('musicbrainz:artist')).toBe(true);
	});

	it('the last.fm cards read plainly', () => {
		expect(KIND_BY_KEY.get('lastfm:album')?.label).toBe('Music');
		expect(KIND_BY_KEY.get('lastfm:artist')?.label).toBe('Concerts');
	});

	it('saving keeps a hidden kind the list already had', () => {
		expect(keepHiddenKinds(['lastfm:album'], ['musicbrainz:album', 'lastfm:album'])).toEqual([
			'lastfm:album',
			'musicbrainz:album'
		]);
		expect(keepHiddenKinds([], ['musicbrainz:artist', 'tmdb:movie'])).toEqual(['musicbrainz:artist']);
		// never adds one the list did not have
		expect(keepHiddenKinds(['lastfm:album'], ['lastfm:album'])).toEqual(['lastfm:album']);
	});
});

describe('free backup sources', () => {
	it('searches MusicBrainz alongside last.fm, once', () => {
		expect(lookupKinds(['lastfm:artist', 'setlistfm:setlist'])).toEqual([
			'lastfm:artist',
			'musicbrainz:artist',
			'setlistfm:setlist'
		]);
		expect(lookupKinds(['musicbrainz:album', 'lastfm:album'])).toEqual(['musicbrainz:album', 'lastfm:album']);
		expect(lookupKinds(['tmdb:movie'])).toEqual(['tmdb:movie']);
	});

	it('music can be looked up with either source connected', () => {
		expect(canLookUp('lastfm:artist', new Set(['musicbrainz:artist']))).toBe(true);
		expect(canLookUp('lastfm:artist', new Set(['lastfm:artist']))).toBe(true);
		expect(canLookUp('lastfm:artist', new Set(['tmdb:movie']))).toBe(false);
		expect(canLookUp('tmdb:movie', new Set(['musicbrainz:artist']))).toBe(false);
	});
});

describe('templates', () => {
	it('never offer MusicBrainz', () => {
		for (const t of TEMPLATES) expect(t.providerKinds.some((k) => k.startsWith('musicbrainz:'))).toBe(false);
	});

	it('albums use last.fm only; concerts use last.fm artists with setlists', () => {
		expect(TEMPLATE_BY_KEY.get('albums')?.providerKinds).toEqual(['lastfm:album']);
		expect(TEMPLATE_BY_KEY.get('concerts')?.providerKinds).toEqual(['lastfm:artist', 'setlistfm:setlist']);
	});

	it('setlists are offered for both artist kinds', () => {
		const forKinds: readonly string[] = LOG_SOURCES[0].forKinds;
		expect(forKinds).toContain('lastfm:artist');
		expect(forKinds).toContain('musicbrainz:artist');
	});
});

/** WCAG relative luminance of a "#rrggbb" color */
function luminance(hex: string) {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const v = parseInt(hex.slice(i, i + 2), 16) / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

describe('category colors', () => {
	it.each(Object.keys(CATEGORY_COLORS))('%s has readable ink on its fill', (name) => {
		expect(contrast(categoryColor(name), categoryInk(name))).toBeGreaterThanOrEqual(4.5);
	});

	it('gives both variables for a style attribute', () => {
		expect(categoryVars('indigo')).toBe('--cat: #3d4fd8; --cat-ink: #ffffff');
		expect(categoryVars('amber')).toBe('--cat: #f2b22c; --cat-ink: #1c1503');
	});

	it('falls back to slate', () => {
		expect(categoryColor('nope')).toBe(CATEGORY_COLORS.slate);
		expect(categoryInk('nope')).toBe('#ffffff');
		expect(categoryTint('nope')).toContain(CATEGORY_COLORS.slate);
	});
});
