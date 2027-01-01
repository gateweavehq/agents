ALTER TABLE `track_report_outbox` ADD `failed_at` integer;--> statement-breakpoint
ALTER TABLE `triggers` ADD `schedule_error` text;