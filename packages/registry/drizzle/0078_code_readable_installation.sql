ALTER TABLE `repositories` ADD `code_readable_installation` text;--> statement-breakpoint
-- Until now a repository reached through another installation was always closed again, so an open
-- one was opened under the installation reaching it today.
UPDATE `repositories` SET `code_readable_installation` = `installation_id` WHERE `code_readable_at` IS NOT NULL;
