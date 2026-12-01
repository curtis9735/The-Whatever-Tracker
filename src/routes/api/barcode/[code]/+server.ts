import { error, json } from '@sveltejs/kit';
import { findByBarcode } from '$lib/server/search/local';
import { isBarcode, lookupOpenFoodFacts } from '$lib/server/providers/openfoodfacts';
import { bookByIsbn, isBookBarcode } from '$lib/server/providers/openlibrary';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params, request }) => {
	const code = params.code.replace(/\D/g, '');
	if (!isBarcode(code)) error(400, 'That does not look like a barcode');

	const library = findByBarcode(locals.user!.id, code);
	if (library.length) return json({ code, library, product: null });

	let product: {
		barcode: string;
		title: string;
		brand?: string;
		imageUrl?: string;
		url: string;
		book?: boolean;
	} | null = null;
	try {
		// ISBN-13 barcodes start with 978/979: ask Open Library before Open Food Facts
		if (isBookBarcode(code)) {
			const book = await bookByIsbn(code, request.signal);
			if (book) {
				product = {
					barcode: code,
					title: book.title,
					brand: book.author,
					imageUrl: book.imageUrl,
					url: book.url,
					book: true
				};
			}
		}
		product ??= await lookupOpenFoodFacts(code, request.signal);
	} catch (e) {
		// Lookup is best-effort: fall through to a blank form with the barcode filled in
		console.warn('[barcode] lookup failed', (e as Error).message);
	}
	return json({ code, library: [], product });
};
