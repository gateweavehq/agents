ALTER TABLE `evaluation_drafts` ADD `edit_revision` text;--> statement-breakpoint
ALTER TABLE `evaluation_drafts` ADD `expectation` text;--> statement-breakpoint
UPDATE `evaluation_drafts` SET `edit_revision` = lower(hex(randomblob(16)));--> statement-breakpoint
-- Older writers can insert drafts without the edit revision.
CREATE TRIGGER `evaluation_drafts_set_edit_revision`
AFTER INSERT ON `evaluation_drafts`
WHEN NEW.`edit_revision` IS NULL
BEGIN
	UPDATE `evaluation_drafts` SET `edit_revision` = lower(hex(randomblob(16))) WHERE `run_id` = NEW.`run_id`;
END;--> statement-breakpoint
-- Older writers erase the conversation link without knowing about draft expectations.
CREATE TRIGGER `runs_clear_evaluation_expectation_on_detach`
AFTER UPDATE OF `conversation_id` ON `runs`
WHEN NEW.`conversation_id` IS NULL
BEGIN
	UPDATE `evaluation_drafts` SET `expectation` = NULL WHERE `run_id` = NEW.`id`;
END;
