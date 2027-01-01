CREATE TABLE `check_turns` (
	`external_id` text NOT NULL,
	`pull_number` integer NOT NULL,
	`turns` integer NOT NULL,
	PRIMARY KEY(`external_id`, `pull_number`)
);
--> statement-breakpoint
ALTER TABLE `check_receipts` ADD `run_id` text;--> statement-breakpoint
ALTER TABLE `check_receipts` ADD `attempt_id` text;--> statement-breakpoint
ALTER TABLE `check_receipts` ADD `cleared_at` integer;