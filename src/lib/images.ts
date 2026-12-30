export interface ImageRef {
	kind: 'upload' | 'url_copy' | 'url_link';
	path: string | null;
	thumbPath: string | null;
	sourceUrl: string | null;
}

/** A photo on a log, as the item page shows it */
export interface LogPhoto extends ImageRef {
	id: number;
}

/** Browser URL for an image row. Thumbnails are used in lists and grids. */
export function imageSrc(img: ImageRef | null | undefined, size: 'thumb' | 'full' = 'thumb'): string | null {
	if (!img) return null;
	if (img.kind === 'url_link') return img.sourceUrl;
	const rel = size === 'thumb' ? img.thumbPath || img.path : img.path;
	return rel ? `/media/${rel}` : null;
}

/** The joined cover columns of a list query (all null when there is no cover) */
export interface ImageColumns {
	img_kind: ImageRef['kind'] | null;
	img_path: string | null;
	img_thumb: string | null;
	img_source: string | null;
}

/** Browser URL of a row's joined cover (thumbnail size), or null */
export function coverSrc(r: ImageColumns): string | null {
	return r.img_kind
		? imageSrc({ kind: r.img_kind, path: r.img_path, thumbPath: r.img_thumb, sourceUrl: r.img_source })
		: null;
}
