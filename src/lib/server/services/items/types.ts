import type { Item } from '../../db/schema';
import type { ListAccess } from '$lib/types';

export interface ItemInput {
	categoryId: number;
	title: string;
	subtitle?: string | null;
	description?: string | null;
	status?: string | null;
	favorite?: boolean;
	barcode?: string | null;
	custom?: Record<string, unknown>;
	provider?: string | null;
	providerKind?: string | null;
	providerId?: string | null;
	externalUrl?: string | null;
	metadata?: Record<string, unknown> | null;
}

/**
 * Each person's own: kept on the item for the list's owner, in item_progress for everyone else. (A
 * person's rating isn't set here: it is the average of their logs, see refreshAverageRating. Item
 * notes are gone: thoughts go in log notes, and the item's text is its shared description.)
 */
export const PERSONAL = ['status', 'favorite'] as const;
export type Progress = Partial<Pick<Item, (typeof PERSONAL)[number]>>;

/**
 * An item as the viewer sees it: the status, rating (their logs' average), favorite and last logged date are theirs
 * (on a list shared with them, never the owner's). `userId` is the list owner's; `access` the viewer's.
 */
export type ViewItem = Item & { access: ListAccess };
