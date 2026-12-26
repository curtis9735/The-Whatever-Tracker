import { describe, expect, it } from 'vitest';
import { photoSizeProblem } from './ImagePicker.svelte';

const MB = 1024 * 1024;

describe('photoSizeProblem', () => {
	it('allows up to 24 MB', () => {
		expect(photoSizeProblem(0)).toBeNull();
		expect(photoSizeProblem(24 * MB)).toBeNull();
	});

	it('says how big a larger selection is, rounded up so it never reads as the limit', () => {
		expect(photoSizeProblem(24 * MB + 1)).toContain('come to 25 MB');
		expect(photoSizeProblem(31 * MB)).toBe(
			'These photos come to 31 MB. The most you can send at once is 24 MB, so pick fewer and add the rest afterwards.'
		);
	});
});
