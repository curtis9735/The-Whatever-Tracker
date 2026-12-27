import { describe, expect, it } from 'vitest';
import { listIconName } from './list-icons';
import { TEMPLATES } from './server/templates';

describe('listIconName', () => {
	it('draws every template icon as a line icon', () => {
		for (const t of TEMPLATES) if (t.key !== 'blank') expect(listIconName(t.icon), t.icon).not.toBeNull();
	});

	it('ignores the emoji presentation mark', () => {
		expect(listIconName('🌶️')).toBe('chili');
		expect(listIconName('🌶')).toBe('chili');
		expect(listIconName('🎬\uFE0F')).toBe('film');
	});

	it('leaves other emoji alone', () => {
		expect(listIconName('🦖')).toBeNull();
		expect(listIconName('')).toBeNull();
	});
});
