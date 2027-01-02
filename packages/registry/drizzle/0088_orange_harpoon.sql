CREATE TABLE `flow_approvals` (
	`run_id` text NOT NULL,
	`step_id` text NOT NULL,
	`action` text NOT NULL,
	`digest` text NOT NULL,
	`approver` text NOT NULL,
	`state` text NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	PRIMARY KEY(`run_id`, `step_id`),
	FOREIGN KEY (`run_id`) REFERENCES `flow_runs`(`id`) ON UPDATE no action ON DELETE no action
);
