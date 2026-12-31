CREATE TABLE `tool_call_limit_counters` (
	`rule_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`day` text NOT NULL,
	`used` integer NOT NULL,
	PRIMARY KEY(`rule_id`, `agent_id`, `day`)
);
--> statement-breakpoint
CREATE TABLE `tool_call_limit_uses` (
	`span_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`run_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`span_id`, `rule_id`)
);
--> statement-breakpoint
CREATE INDEX `tool_call_limit_uses_created_at_idx` ON `tool_call_limit_uses` (`created_at`);--> statement-breakpoint
ALTER TABLE `tool_call_rules` ADD `daily_limit` integer;