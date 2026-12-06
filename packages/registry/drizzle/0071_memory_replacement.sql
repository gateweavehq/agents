ALTER TABLE `memories` ADD `topic_key` text;--> statement-breakpoint
ALTER TABLE `memories` ADD `supersedes` text;--> statement-breakpoint
CREATE INDEX `memories_topic_idx` ON `memories` (`scope`,`scope_id`,`topic_key`);--> statement-breakpoint
CREATE INDEX `memories_supersedes_idx` ON `memories` (`supersedes`);