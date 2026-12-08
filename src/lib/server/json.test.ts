import { describe, expect, it } from 'vitest';
import { parseKinds, parseObject, parseStatuses, safeJson } from './json';

describe('json helpers', () => {
	it('safeJson falls back on empty or bad input', () => {
		expect(safeJson('{"a":1}', null)).toEqual({ a: 1 });
		expect(safeJson('nope', 7)).toBe(7);
		expect(safeJson(null, 'x')).toBe('x');
	});
	it('parseObject only returns plain objects', () => {
		expect(parseObject('{"a":1}')).toEqual({ a: 1 });
		expect(parseObject('[1]')).toEqual({});
		expect(parseObject('oops')).toEqual({});
		expect(parseObject(null)).toEqual({});
	});
	it('parseStatuses / parseKinds always give arrays', () => {
		expect(parseStatuses('[{"key":"a","label":"A"}]')).toHaveLength(1);
		expect(parseStatuses('{"x":1}')).toEqual([]);
		expect(parseStatuses('bad')).toEqual([]);
		expect(parseKinds('["tmdb:movie"]')).toEqual(['tmdb:movie']);
		expect(parseKinds('bad')).toEqual([]);
	});
});
