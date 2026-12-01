CREATE TABLE `dismissed_duplicates` (
	`category_id` integer NOT NULL,
	`item_id_a` integer NOT NULL,
	`item_id_b` integer NOT NULL,
	PRIMARY KEY(`item_id_a`, `item_id_b`),
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id_a`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id_b`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dismissed_duplicates_category_idx` ON `dismissed_duplicates` (`category_id`);--> statement-breakpoint
CREATE INDEX `dismissed_duplicates_b_idx` ON `dismissed_duplicates` (`item_id_b`);