CREATE TABLE `listenbrainz_accounts` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`category_id` integer,
	`start_from` integer DEFAULT 0 NOT NULL,
	`synced_until` integer DEFAULT 0 NOT NULL,
	`job` text,
	`job_floor` integer,
	`cursor_ts` integer,
	`job_end` integer,
	`backfilled_at` integer,
	`last_sync_at` integer,
	`next_sync_at` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`error_message` text,
	`error_count` integer DEFAULT 0 NOT NULL,
	`found` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `lastfm_scrobbles` ADD `source` text DEFAULT 'lastfm' NOT NULL;