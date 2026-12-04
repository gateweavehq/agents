CREATE TABLE `release_links` (
	`release_key` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`trigger_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`version` text NOT NULL,
	`source_id` text NOT NULL,
	`secret_slot` text NOT NULL,
	`body` text NOT NULL,
	`next_at` integer,
	`attempt_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`acknowledged_at` integer,
	`last_outcome` text
);
