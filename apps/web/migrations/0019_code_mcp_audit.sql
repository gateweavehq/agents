CREATE TABLE `code_mcp_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`consent_id` text,
	`workspace_id` text,
	`repository_id` text,
	`tool` text NOT NULL,
	`pull_request` integer,
	`head_sha` text,
	`base_sha` text,
	`bytes` integer DEFAULT 0 NOT NULL,
	`outcome` text NOT NULL,
	`refusal` text,
	`status` integer,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	CONSTRAINT "codeMcpAudit_outcome" CHECK("code_mcp_audit"."outcome" IN ('success', 'error', 'refused'))
);
--> statement-breakpoint
CREATE INDEX `codeMcpAudit_workspace_created_idx` ON `code_mcp_audit` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `codeMcpAudit_user_created_idx` ON `code_mcp_audit` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `codeMcpAudit_created_idx` ON `code_mcp_audit` (`created_at`);