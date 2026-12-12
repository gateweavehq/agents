CREATE TABLE `tool_call_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text,
	`server_asset_id` text,
	`tool_name` text,
	`effect` text NOT NULL,
	`conditions` text NOT NULL,
	`message` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `tool_calls` ADD `rule_id` text;--> statement-breakpoint
ALTER TABLE `tool_calls` ADD `rule_effect` text;