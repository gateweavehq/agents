CREATE TABLE `code_readers` (
	`repository_id` text NOT NULL,
	`subject` text NOT NULL,
	`grant_id` text NOT NULL,
	`granted_by` text NOT NULL,
	`granted_at` integer NOT NULL,
	PRIMARY KEY(`repository_id`, `subject`),
	FOREIGN KEY (`repository_id`) REFERENCES `repositories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_readers_grant_idx` ON `code_readers` (`grant_id`);--> statement-breakpoint
CREATE INDEX `code_readers_subject_idx` ON `code_readers` (`subject`);--> statement-breakpoint
ALTER TABLE `repositories` ADD `code_readable_at` integer;--> statement-breakpoint
ALTER TABLE `repositories` ADD `code_readable_by` text;