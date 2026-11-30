CREATE TABLE `plex_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`at` integer NOT NULL,
	`event` text NOT NULL,
	`plex_user` text,
	`title` text,
	`result` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plex_events_user_idx` ON `plex_events` (`user_id`,`at`);--> statement-breakpoint
CREATE TABLE `plex_hooks` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`token` text,
	`plex_username` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plex_hooks_token_idx` ON `plex_hooks` (`token`);--> statement-breakpoint
ALTER TABLE `checkins` ADD `source` text;