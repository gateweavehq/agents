CREATE TABLE `external_mcp_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`consent_id` text NOT NULL,
	`workspace_slug` text,
	`tool` text NOT NULL,
	`input_hash` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	CONSTRAINT "externalMcpAudit_outcome" CHECK("external_mcp_audit"."outcome" IN ('started', 'success', 'error', 'refused'))
);
--> statement-breakpoint
CREATE INDEX `externalMcpAudit_client_created_idx` ON `external_mcp_audit` (`client_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `externalMcpAudit_user_created_idx` ON `external_mcp_audit` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `externalMcpAudit_workspace_created_idx` ON `external_mcp_audit` (`workspace_slug`,`created_at`);