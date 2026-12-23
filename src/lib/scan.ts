/** What /api/barcode/[code] found out about a code that isn't in any list yet */
export interface ScannedProduct {
	title: string;
	brand?: string | null;
	imageUrl?: string | null;
	book?: boolean;
}

/** The "new item" page, filled in from a scan (just the barcode when nothing was found) */
export function newItemFromScan(code: string, product?: ScannedProduct | null): string {
	const params = new URLSearchParams({ barcode: code });
	if (product) {
		params.set('title', product.title);
		if (product.brand) params.set('subtitle', product.brand);
		if (product.imageUrl) params.set('image', product.imageUrl);
		if (product.book) params.set('book', '1');
	}
	return `/items/new?${params}`;
}
