CREATE TABLE `review_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`repository_external_id` text NOT NULL,
	`pull_number` integer NOT NULL,
	`review_commit` text NOT NULL,
	`review_id` text NOT NULL,
	`reviewer_id` text NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_receipts_once` ON `review_receipts` (`provider`,`repository_external_id`,`pull_number`,`review_commit`,`review_id`);