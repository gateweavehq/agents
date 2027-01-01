CREATE TABLE `alarm_note` (
	`workspace_id` text NOT NULL,
	`step` text NOT NULL,
	`failed_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `step`)
);
--> statement-breakpoint
CREATE TABLE `move_wait` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`since` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workspace_deletion` ADD `failed_at` integer;