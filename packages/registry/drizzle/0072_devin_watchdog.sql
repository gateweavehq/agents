CREATE TABLE IF NOT EXISTS `devin_watchdog_sessions` (
	`binding_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`handoff_key` text,
	`evidence_id` text,
	`episode_key` text,
	`message_cursor` text,
	`message_scan_complete` integer DEFAULT false NOT NULL,
	`scan_handoff_key` text,
	`scan_evidence_id` text,
	`scan_revoked_evidence_id` text,
	`next_poll_at` integer,
	`lease_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_observed_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
