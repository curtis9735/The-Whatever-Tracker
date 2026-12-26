import { FIELD_TYPES } from '$lib/fields';
import type { FieldScope, FieldType } from '$lib/types';

/** A custom field as edited on the page, before Save */
export interface FieldDraft {
	uid: string;
	id: number | null;
	scope: FieldScope;
	type: FieldType;
	label: string;
	unit: string;
	options: string;
	showOnCard: boolean;
	removed: boolean;
}

interface FieldRow {
	id: number;
	scope: FieldScope;
	type: FieldType;
	label: string;
	unit: string | null;
	options: string[] | null;
	showOnCard: boolean;
}

export const draftsFrom = (rows: FieldRow[]): FieldDraft[] =>
	rows.map((f) => ({
		uid: `f${f.id}`,
		id: f.id,
		scope: f.scope,
		type: f.type,
		label: f.label,
		unit: f.unit ?? '',
		options: (f.options ?? []).join(', '),
		showOnCard: f.showOnCard,
		removed: false
	}));

/** Who the list is shared with: person id → none, view or edit */
export const rolesFrom = (people: { id: number; role: string }[]): Record<number, string> =>
	Object.fromEntries(people.map((p) => [p.id, p.role]));

/** "Wishlist" or "Planning or Watching next": the planned statuses, which put an item in Up next */
export function plannedLabelsFor(statuses: { label: string; group: string }[]): string {
	const names = statuses
		.filter((s) => s.group === 'planned' && s.label.trim())
		.map((s) => `“${s.label.trim()}”`);
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : (names[0] ?? '');
}

export const typeLabel = (t: string) => FIELD_TYPES.find((x) => x.value === t)?.label ?? t;
export const hasChoices = (t: FieldType) => t === 'select' || t === 'multiselect';

/** For the delete card: "The person" or "The 3 people" the list is shared with */
export const sharedPeople = (n: number) => (n === 1 ? 'The person' : `The ${n} people`);

/** YYYY-MM-DD in the browser's time zone */
export const localDate = (ms: number) => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
