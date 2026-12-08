import { error } from '@sveltejs/kit';
import type { z } from 'zod';
import { validEpisode } from '$lib/episodes';
import { parseCustomFields } from '$lib/fields';
import { parseRatingInput } from '$lib/ratings';
import { isFinished } from '$lib/status';
import type { FieldDef, StatusDef } from '$lib/types';
import type { Category } from './db/schema';
import { localDay } from './day';
import { parseTagInput, type ItemInput, type LogInput } from './services/items';

type Parsed<T> = { ok: false; error: string } | ({ ok: true } & T);

const str = (form: FormData, name: string, max = 500) => {
	const v = String(form.get(name) ?? '').trim();
	return v ? v.slice(0, max) : null;
};

/** A positive whole number from a route param or form value, or null. */
export function idOrNull(value: unknown): number | null {
	if (value === null || value === undefined) return null;
	const id = Number(value);
	return Number.isInteger(id) && id > 0 ? id : null;
}

/** A positive whole number from a route param or form value; anything else is a 404 ("Item not found"). */
export function parseId(value: unknown, what = 'Item'): number {
	const id = idOrNull(value);
	if (id === null) error(404, `${what} not found`);
	return id;
}

/** A form value as the browser sent it ('' when missing). */
export function formString(form: FormData, key: string, fallback = ''): string {
	return String(form.get(key) ?? fallback);
}

/** A form value, trimmed and cut to `max` characters ('' when missing). */
export function formText(form: FormData, key: string, max?: number): string {
	const v = String(form.get(key) ?? '').trim();
	return max === undefined ? v : v.slice(0, max);
}

/** A whole number made only of digits, or null. */
export function formInt(form: FormData, key: string): number | null {
	const raw = String(form.get(key) ?? '');
	return /^\d+$/.test(raw) ? Number(raw) : null;
}

/** A checkbox: true when it was ticked. */
export function formBool(form: FormData, key: string): boolean {
	return form.get(key) === 'on';
}

/**
 * A form field holding JSON, checked against a zod schema. `unreadable` is the message for text that
 * isn't JSON; `invalid` (a message, or one made from the zod error) is for JSON of the wrong shape and
 * defaults to `unreadable`.
 */
export function parseJsonField<T>(
	form: FormData,
	key: string,
	schema: z.ZodType<T>,
	messages: { unreadable: string; invalid?: string | ((error: z.ZodError<T>) => string) },
	fallback = '[]'
): { ok: true; data: T } | { ok: false; message: string } {
	let raw: unknown;
	try {
		raw = JSON.parse(String(form.get(key) ?? fallback));
	} catch {
		return { ok: false, message: messages.unreadable };
	}
	const parsed = schema.safeParse(raw);
	if (parsed.success) return { ok: true, data: parsed.data };
	const invalid = messages.invalid ?? messages.unreadable;
	return { ok: false, message: typeof invalid === 'function' ? invalid(parsed.error) : invalid };
}

export function todayIso() {
	return localDay();
}

export function parseItemForm(
	form: FormData,
	category: Category,
	fields: FieldDef[]
): Parsed<{ data: ItemInput & { custom: Record<string, unknown> }; tags: string[] }> {
	const title = str(form, 'title', 300);
	if (!title) return { ok: false, error: 'Give it a name.' };
	const custom = parseCustomFields(fields, form, 'cf_');
	if (custom.error) return { ok: false, error: custom.error };
	const status = str(form, 'status', 60);
	return {
		ok: true,
		data: {
			categoryId: category.id,
			title,
			subtitle: str(form, 'subtitle', 300),
			description: str(form, 'description', 20000),
			status: status && category.statuses.some((s) => s.key === status) ? status : null,
			favorite: form.get('favorite') === 'on',
			barcode: str(form, 'barcode', 40)?.replace(/\s/g, '') ?? null,
			custom: custom.values
		},
		tags: parseTagInput(String(form.get('tags') ?? ''))
	};
}

/** Log inputs are prefixed `log_` / `lf_` so a log can share a form with an item. */
export function parseLogForm(
	form: FormData,
	category: Category,
	logFields: FieldDef[]
): Parsed<{ data: LogInput }> {
	const date = str(form, 'log_date', 10) ?? todayIso();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Pick a valid date.' };
	const custom = parseCustomFields(logFields, form, 'lf_');
	if (custom.error) return { ok: false, error: custom.error };
	const priceRaw = str(form, 'log_price', 20);
	const price = priceRaw === null ? null : Number(priceRaw.replace(',', '.'));
	if (price !== null && !Number.isFinite(price)) return { ok: false, error: 'Price must be a number.' };

	// `log_external` present but empty clears it; absent leaves it untouched
	let external: Record<string, unknown> | null | undefined = undefined;
	const ext = str(form, 'log_external', 50000);
	if (ext) {
		try {
			external = JSON.parse(ext);
		} catch {
			external = undefined;
		}
	} else if (form.has('log_external')) {
		external = null;
	}

	return {
		ok: true,
		data: {
			date,
			rating: parseRatingInput(form.get('log_rating')),
			notes: str(form, 'log_notes', 20000),
			location: str(form, 'log_location', 300),
			price,
			custom: custom.values,
			external
		}
	};
}

/**
 * The episode picked on a log form (`log_season` + `log_episode`): null when none was picked,
 * 'invalid' when the numbers make no sense.
 */
export function parseEpisodePick(
	form: FormData,
	prefix = 'log_'
): { season: number; episode: number } | null | 'invalid' {
	const s = str(form, `${prefix}season`, 6);
	const e = str(form, `${prefix}episode`, 6);
	if (s === null && e === null) return null;
	const season = Number(s);
	const episode = Number(e);
	return validEpisode(season, episode) ? { season, episode } : 'invalid';
}

/**
 * The date to record as a new item's first log: only for finished statuses, and only if the
 * "When" date was left filled in (clearing it means "don't record when").
 */
export function firstLogDate(form: FormData, statuses: StatusDef[], status: string | null): string | null {
	if (!isFinished(statuses, status)) return null;
	const date = String(form.get('log_date') ?? '').trim();
	return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}
