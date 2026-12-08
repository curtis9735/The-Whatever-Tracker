import { describe, expect, it } from 'vitest';
import { CATEGORY_COLORS, KIND_BY_KEY, SETLIST_SOURCE } from '../kinds';
import { DEFAULT_STATUSES, TEMPLATE_BY_KEY, TEMPLATES } from './templates';

const GROUPS = ['planned', 'active', 'done', 'dropped'];
const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'select', 'multiselect', 'boolean', 'url'];
const KEY = /^[a-z0-9][a-z0-9_-]*$/;

const unique = (xs: string[]) => new Set(xs).size === xs.length;

describe('category templates', () => {
	it('has templates, indexed by key', () => {
		expect(TEMPLATES.length).toBeGreaterThan(0);
		expect(TEMPLATE_BY_KEY.size).toBe(TEMPLATES.length);
		for (const t of TEMPLATES) expect(TEMPLATE_BY_KEY.get(t.key)).toBe(t);
	});

	it('has unique, url-safe keys and unique names', () => {
		expect(unique(TEMPLATES.map((t) => t.key))).toBe(true);
		expect(unique(TEMPLATES.map((t) => t.name))).toBe(true);
		for (const t of TEMPLATES) expect(t.key).toMatch(KEY);
	});

	it.each(TEMPLATES.map((t) => [t.key, t] as const))('%s: has its basics', (_k, t) => {
		expect(t.name.trim()).not.toBe('');
		expect(t.icon.trim()).not.toBe('');
		expect(t.description.trim()).not.toBe('');
		expect(Object.keys(CATEGORY_COLORS)).toContain(t.color);
	});

	it.each(TEMPLATES.map((t) => [t.key, t] as const))('%s: statuses are valid', (_k, t) => {
		expect(t.statuses.length).toBeGreaterThan(0);
		expect(unique(t.statuses.map((s) => s.key))).toBe(true);
		expect(unique(t.statuses.map((s) => s.label))).toBe(true);
		for (const s of t.statuses) {
			expect(s.key).toMatch(KEY);
			expect(s.label.trim()).not.toBe('');
			expect(GROUPS).toContain(s.group);
		}
		// A list can be started and finished
		const groups = t.statuses.map((s) => s.group);
		expect(groups).toContain('planned');
		expect(groups).toContain('done');
	});

	it.each(TEMPLATES.map((t) => [t.key, t] as const))('%s: fields are valid', (_k, t) => {
		expect(unique(t.fields.map((f) => `${f.scope ?? 'item'}:${f.key}`))).toBe(true);
		for (const f of t.fields) {
			expect(f.key).toMatch(KEY);
			expect(f.label.trim()).not.toBe('');
			expect(FIELD_TYPES).toContain(f.type);
			expect(['item', 'log', undefined]).toContain(f.scope);
			if (f.type === 'select' || f.type === 'multiselect') {
				expect(f.options?.length).toBeGreaterThan(0);
				expect(unique(f.options!)).toBe(true);
			} else {
				expect(f.options ?? []).toEqual([]);
			}
			if (f.unit) expect(f.type).toBe('number');
		}
	});

	it.each(TEMPLATES.map((t) => [t.key, t] as const))(
		'%s: provider kinds are known and not repeated',
		(_k, t) => {
			expect(unique(t.providerKinds)).toBe(true);
			for (const kind of t.providerKinds) expect(KIND_BY_KEY.has(kind) || kind === SETLIST_SOURCE).toBe(true);
		}
	);
});

describe('default statuses', () => {
	it('cover every stage with unique keys', () => {
		expect(unique(DEFAULT_STATUSES.map((s) => s.key))).toBe(true);
		expect(new Set(DEFAULT_STATUSES.map((s) => s.group))).toEqual(new Set(GROUPS));
	});
});
