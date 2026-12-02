import { describe, expect, it } from 'vitest';
import { averageStored, formatPoints, formatRating, parseRatingInput, toDisplay, toStored } from './ratings';

describe('ratings', () => {
	it('are whole numbers out of 10, stored as tens', () => {
		expect(toStored(8)).toBe(80);
		expect(toStored(10)).toBe(100);
		expect(toStored(1)).toBe(10);
		expect(toStored(null)).toBeNull();
		expect(toStored(undefined)).toBeNull();
	});

	it('round to a whole number and clamp', () => {
		expect(toStored(7.4)).toBe(70);
		expect(toStored(7.5)).toBe(80);
		expect(toStored(12)).toBe(100);
		expect(toStored(-1)).toBe(0);
	});

	it('read back what was stored', () => {
		expect(toDisplay(toStored(6))).toBe(6);
		// An average of logs can fall between two whole numbers
		expect(toDisplay(85)).toBe(8.5);
		expect(toDisplay(55)).toBe(5.5);
		expect(toDisplay(null)).toBeNull();
	});

	it('format for display', () => {
		expect(formatRating(90)).toBe('9/10');
		expect(formatRating(0)).toBe('0/10');
		expect(formatRating(null)).toBe('');
	});

	it('show one decimal only when an average is not a whole number', () => {
		expect(formatRating(55)).toBe('5.5/10');
		expect(formatRating(80)).toBe('8/10');
		expect(formatRating(33)).toBe('3.3/10');
		expect(formatPoints(7)).toBe('7');
		expect(formatPoints(7.04)).toBe('7');
		expect(formatPoints(7.25)).toBe('7.3');
	});

	it('average the rated logs, rounded to a whole number on the 0-100 scale', () => {
		expect(averageStored([10, 100])).toBe(55);
		expect(averageStored([10, null, 100, undefined])).toBe(55);
		expect(averageStored([10, 20, 20])).toBe(17);
		expect(averageStored([null])).toBeNull();
		expect(averageStored([])).toBeNull();
	});

	it('parse form input', () => {
		expect(parseRatingInput('')).toBeNull();
		expect(parseRatingInput('abc')).toBeNull();
		expect(parseRatingInput('7')).toBe(70);
		expect(parseRatingInput('7.5')).toBe(80);
	});
});
