CREATE TABLE `check_continuation_opt_ins` (
	`repository_id` text PRIMARY KEY NOT NULL,
	`registry_id` text NOT NULL,
	`external_id` text NOT NULL,
	`installation_id` text NOT NULL,
	`connection` text NOT NULL,
	`epoch` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`checks` text NOT NULL,
	`max_turns_per_pr` integer DEFAULT 3 NOT NULL,
	`revision` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `check_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`repository_id` text NOT NULL,
	`external_id` text NOT NULL,
	`pull_number` integer NOT NULL,
	`head_sha` text NOT NULL,
	`check_suite_id` text NOT NULL,
	`delivery_id` text,
	`opt_in_revision` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`settled_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `check_receipts_once` ON `check_receipts` (`external_id`,`pull_number`,`head_sha`,`check_suite_id`);--> statement-breakpoint
CREATE INDEX `check_receipts_due_idx` ON `check_receipts` (`status`,`next_attempt_at`);