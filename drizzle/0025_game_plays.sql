CREATE TABLE `play_players` (
	`play_id` integer NOT NULL,
	`position` integer NOT NULL,
	`user_id` integer,
	`name` text NOT NULL,
	`guest` integer DEFAULT false NOT NULL,
	`team` integer,
	`score` integer,
	`won` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`play_id`, `position`),
	FOREIGN KEY (`play_id`) REFERENCES `plays`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `play_players_user_idx` ON `play_players` (`user_id`);--> statement-breakpoint
CREATE TABLE `plays` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` integer NOT NULL,
	`client_id` text NOT NULL,
	`date` text NOT NULL,
	`place` text,
	`mode` text NOT NULL,
	`low_wins` integer DEFAULT false NOT NULL,
	`coop_won` integer,
	`teams` text,
	`created_by` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plays_client_idx` ON `plays` (`client_id`);--> statement-breakpoint
CREATE INDEX `plays_item_date_idx` ON `plays` (`item_id`,`date`);--> statement-breakpoint
ALTER TABLE `item_logs` ADD `play_id` integer REFERENCES plays(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `logs_play_idx` ON `item_logs` (`play_id`);