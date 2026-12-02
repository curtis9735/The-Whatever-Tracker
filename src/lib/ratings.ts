// A rating you give (on a log) is a whole number from 1 to 10. It is stored as 0–100 (tens only), which
// keeps sorting and "minimum rating" filters simple.
//
// An item's own rating is the average of a person's rated logs, so it can fall between whole numbers:
// it is stored rounded to a whole number on the same 0–100 scale (ratings 10 and 100 give 55, shown as
// 5.5/10). Everything that shows a rating goes through formatRating, which adds the decimal only when
// there is one.

export const RATING_MAX = 10;

/** A whole number out of 10 (anything between is rounded, anything outside is clamped). */
export function toStored(display: number | null | undefined): number | null {
	if (display === null || display === undefined || Number.isNaN(display)) return null;
	return Math.round(Math.min(Math.max(display, 0), RATING_MAX)) * 10;
}

/** Points out of 10, with a decimal when the stored value (an average) isn't a multiple of ten */
export function toDisplay(stored: number | null | undefined): number | null {
	if (stored === null || stored === undefined) return null;
	return stored / 10;
}

/** "8" or "5.5": one decimal only when it isn't whole */
export function formatPoints(points: number): string {
	const rounded = Math.round(points * 10) / 10;
	return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatRating(stored: number | null | undefined): string {
	const v = toDisplay(stored);
	return v === null ? '' : `${formatPoints(v)}/${RATING_MAX}`;
}

/** Parses a form value out of 10; empty means "no rating". */
export function parseRatingInput(raw: unknown): number | null {
	if (raw === null || raw === undefined) return null;
	const s = String(raw).trim();
	if (s === '') return null;
	const n = Number(s);
	if (!Number.isFinite(n)) return null;
	return toStored(n);
}

/** The average of some stored ratings, rounded to a whole number on the 0–100 scale (null for none) */
export function averageStored(ratings: (number | null | undefined)[]): number | null {
	const rated = ratings.filter((r): r is number => r !== null && r !== undefined);
	if (!rated.length) return null;
	return Math.round(rated.reduce((a, b) => a + b, 0) / rated.length);
}
