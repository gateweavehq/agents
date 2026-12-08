CREATE TABLE `mcp_tool_pins` (
	`asset_id` text NOT NULL,
	`version` integer NOT NULL,
	`tools` text NOT NULL,
	`accepted_at` integer NOT NULL,
	`accepted_by` text,
	`pending_tools` text,
	`pending_at` integer,
	PRIMARY KEY(`asset_id`, `version`),
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `mcp_tool_policy` (
	`id` integer PRIMARY KEY NOT NULL,
	`auto_accept` integer NOT NULL,
	`set_by` text NOT NULL,
	`set_at` integer NOT NULL
);
