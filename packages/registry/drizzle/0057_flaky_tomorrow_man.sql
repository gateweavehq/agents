CREATE TABLE `release_receipts` (
	`repository` text NOT NULL,
	`version` text NOT NULL,
	`trigger_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`source_digest` text NOT NULL,
	`flow_revision` text NOT NULL,
	`text` text NOT NULL,
	`run_id` text,
	PRIMARY KEY(`repository`, `version`)
);
--> statement-breakpoint
CREATE TABLE `release_transport_ids` (
	`trigger_id` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`repository` text NOT NULL,
	`version` text NOT NULL
);
