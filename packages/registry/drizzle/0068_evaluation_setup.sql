ALTER TABLE `runs` ADD `evaluation_setup` text;--> statement-breakpoint
-- A Registry from before this migration still detaches runs by clearing conversation_id.
CREATE TRIGGER `runs_clear_evaluation_setup_on_detach`
AFTER UPDATE OF `conversation_id` ON `runs`
WHEN NEW.`conversation_id` IS NULL AND NEW.`evaluation_setup` IS NOT NULL
BEGIN
	UPDATE `runs` SET `evaluation_setup` = NULL WHERE `id` = NEW.`id`;
END;
