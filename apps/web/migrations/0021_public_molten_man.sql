CREATE TABLE `job_run` (
	`name` text PRIMARY KEY NOT NULL,
	`ran_at` integer NOT NULL,
	`ok` integer NOT NULL
);
--> statement-breakpoint
-- The daily jobs count from the deploy that added them, so that none reads late before its first run.
INSERT INTO `job_run` (`name`, `ran_at`, `ok`) VALUES
	('erasures', unixepoch() * 1000, 1),
	('pruning', unixepoch() * 1000, 1),
	('workspace-deletions', unixepoch() * 1000, 1),
	('moves', unixepoch() * 1000, 1),
	('demo-cleanup', unixepoch() * 1000, 1);
