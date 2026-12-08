import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
const { formBool, formInt, formString, formText, idOrNull, parseId, parseJsonField } =
	await import('./forms');

const form = (entries: Record<string, string>) => {
	const fd = new FormData();
	for (const [k, v] of Object.entries(entries)) fd.set(k, v);
	return fd;
};

describe('parseId / idOrNull', () => {
	it('accepts positive whole numbers', () => {
		expect(parseId('42')).toBe(42);
		expect(idOrNull('7')).toBe(7);
		expect(idOrNull(3)).toBe(3);
	});

	it('rejects everything else', () => {
		for (const bad of ['0', '-1', '1.5', 'abc', '', null, undefined, 'NaN']) {
			expect(idOrNull(bad)).toBeNull();
		}
	});

	it('throws a 404 naming what was not found', () => {
		expect.assertions(4);
		try {
			parseId('nope');
		} catch (e) {
			expect((e as { status: number }).status).toBe(404);
			expect((e as { body: { message: string } }).body.message).toBe('Item not found');
		}
		try {
			parseId(null, 'Log');
		} catch (e) {
			expect((e as { status: number }).status).toBe(404);
			expect((e as { body: { message: string } }).body.message).toBe('Log not found');
		}
	});
});

describe('form readers', () => {
	it('formString keeps the value as sent', () => {
		expect(formString(form({ a: '  hi ' }), 'a')).toBe('  hi ');
		expect(formString(form({}), 'a')).toBe('');
		expect(formString(form({}), 'a', 'slate')).toBe('slate');
	});

	it('formText trims and cuts', () => {
		expect(formText(form({ a: '  hello  ' }), 'a')).toBe('hello');
		expect(formText(form({ a: '  hello  ' }), 'a', 3)).toBe('hel');
		expect(formText(form({}), 'a', 3)).toBe('');
	});

	it('formInt takes only digits', () => {
		expect(formInt(form({ a: '12' }), 'a')).toBe(12);
		expect(formInt(form({ a: '-1' }), 'a')).toBeNull();
		expect(formInt(form({ a: '1.5' }), 'a')).toBeNull();
		expect(formInt(form({ a: '' }), 'a')).toBeNull();
		expect(formInt(form({}), 'a')).toBeNull();
	});

	it('formBool is true only for a ticked checkbox', () => {
		expect(formBool(form({ a: 'on' }), 'a')).toBe(true);
		expect(formBool(form({ a: 'off' }), 'a')).toBe(false);
		expect(formBool(form({}), 'a')).toBe(false);
	});
});

describe('parseJsonField', () => {
	const schema = z.array(z.object({ n: z.number().max(5, 'Too big') })).min(1, 'Need one');
	const messages = { unreadable: 'Cannot read', invalid: (e: z.ZodError) => e.issues[0]?.message ?? 'Bad' };

	it('returns the parsed data', () => {
		const r = parseJsonField(form({ f: '[{"n":2}]' }), 'f', schema, messages);
		expect(r).toEqual({ ok: true, data: [{ n: 2 }] });
	});

	it('reports text that is not JSON', () => {
		expect(parseJsonField(form({ f: '{oops' }), 'f', schema, messages)).toEqual({
			ok: false,
			message: 'Cannot read'
		});
	});

	it('reports JSON of the wrong shape, using the schema message when asked', () => {
		expect(parseJsonField(form({ f: '[]' }), 'f', schema, messages)).toEqual({
			ok: false,
			message: 'Need one'
		});
		expect(parseJsonField(form({ f: '[{"n":9}]' }), 'f', schema, messages)).toEqual({
			ok: false,
			message: 'Too big'
		});
	});

	it('falls back to the unreadable message and to an empty list when the field is missing', () => {
		expect(parseJsonField(form({ f: '"x"' }), 'f', schema, { unreadable: 'Cannot read' })).toEqual({
			ok: false,
			message: 'Cannot read'
		});
		expect(parseJsonField(form({}), 'f', z.array(z.number()), { unreadable: 'x' })).toEqual({
			ok: true,
			data: []
		});
	});
});
