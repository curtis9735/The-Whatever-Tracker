import { describe, expect, it } from 'vitest';
import { newItemFromScan } from './scan';

const query = (url: string) => Object.fromEntries(new URL(url, 'http://localhost').searchParams);

describe('newItemFromScan', () => {
	it('passes only the barcode when nothing was found', () => {
		expect(newItemFromScan('123', null)).toBe('/items/new?barcode=123');
	});

	it('fills in what was found, leaving out empty parts', () => {
		expect(query(newItemFromScan('123', { title: 'Hot & Sweet', brand: '', imageUrl: null }))).toEqual({
			barcode: '123',
			title: 'Hot & Sweet'
		});
	});

	it('marks a book, so it goes to a book list', () => {
		const url = newItemFromScan('978', { title: 'Dune', brand: 'Herbert', imageUrl: 'x.jpg', book: true });
		expect(query(url)).toEqual({
			barcode: '978',
			title: 'Dune',
			subtitle: 'Herbert',
			image: 'x.jpg',
			book: '1'
		});
	});
});
