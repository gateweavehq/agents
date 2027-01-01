ALTER TABLE `conversations` ADD `press_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_press_idx` ON `conversations` (`started_by`,`press_key`);--> statement-breakpoint
ALTER TABLE `triggers` ADD `form_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `triggers_form_idx` ON `triggers` (`created_by`,`form_key`);