import type { StatusDef } from '$lib/types';

/** JSON.parse that gives `fallback` for empty or malformed input instead of throwing */
export function safeJson<T>(s: string | null | undefined, fallback: T): T {
	if (!s) return fallback;
	try {
		return JSON.parse(s) as T;
	} catch {
		return fallback;
	}
}

/** A stored JSON object (custom fields, external ids, metadata); anything else is `{}` */
export function parseObject(s: string | null | undefined): Record<string, unknown> {
	const v = safeJson<unknown>(s, null);
	return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** A list's stored statuses; `[]` when missing or malformed */
export function parseStatuses(s: string | null | undefined): StatusDef[] {
	const v = safeJson<unknown>(s, []);
	return Array.isArray(v) ? (v as StatusDef[]) : [];
}

/** A list's stored provider kinds; `[]` when missing or malformed */
export function parseKinds(s: string | null | undefined): string[] {
	const v = safeJson<unknown>(s, []);
	return Array.isArray(v) ? (v as string[]) : [];
}
