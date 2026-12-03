ALTER TABLE `runs` ADD `cost_reported` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Before this column, a cost that cannot be the reservation fallback must have been reported.
-- One equal to its reservation may be either, so it stays uncounted rather than overstating the average.
UPDATE `runs` SET `cost_reported` = 1 WHERE `cost` IS NOT NULL AND (`reserved_cost` IS NULL OR `cost` != `reserved_cost`);