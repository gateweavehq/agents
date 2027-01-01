-- Custom SQL migration: one of each, however many requests arrive at once.
--
-- The plugin reads and then writes, so two presses could both find nothing and both write. The
-- database now decides. A server that already holds such twins keeps one of each first.
--
-- Two open invitations to one address: the one that lasts longest stays open, the others are
-- withdrawn and kept.
UPDATE `invitation` SET `status` = 'canceled' WHERE `status` = 'pending' AND `rowid` NOT IN (
	SELECT `keep` FROM (
		SELECT `rowid` AS `keep`, row_number() OVER (
			PARTITION BY `organization_id`, `email` ORDER BY `expires_at` DESC, `rowid` DESC
		) AS `place`
		FROM `invitation` WHERE `status` = 'pending'
	) WHERE `place` = 1
);--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_pending_unique` ON `invitation` (`organization_id`,`email`) WHERE `status` = 'pending';--> statement-breakpoint
-- An invitation past its end still reads `pending`, and the plugin does not withdraw it when the
-- address is invited again. It makes way here, or it would refuse the new one.
CREATE TRIGGER `invitation_expired_makes_way`
BEFORE INSERT ON `invitation`
WHEN new.`status` = 'pending'
BEGIN
	UPDATE `invitation` SET `status` = 'canceled'
	WHERE `organization_id` = new.`organization_id` AND `email` = new.`email` AND `status` = 'pending'
		AND `expires_at` <= cast(unixepoch('subsecond') * 1000 as integer);
END;--> statement-breakpoint
-- One person, one membership of a workspace. Of two rows the one with the most rights stays (owner,
-- then admin, then member), and of equals the first written. No table here refers to a membership
-- row by its id. A workspace's registry does, in `code_readers.subject` (`member:<id>`), which SQL
-- cannot reach: a code grant to a row that goes stops counting, because every read checks the row,
-- and it can be given again. It never gives anyone more than they had.
DELETE FROM `member` WHERE `rowid` NOT IN (
	SELECT `keep` FROM (
		SELECT `rowid` AS `keep`, row_number() OVER (
			PARTITION BY `organization_id`, `user_id` ORDER BY CASE
				WHEN instr(',' || `role` || ',', ',owner,') > 0 THEN 0
				WHEN instr(',' || `role` || ',', ',admin,') > 0 THEN 1
				ELSE 2
			END, `rowid`
		) AS `place`
		FROM `member`
	) WHERE `place` = 1
);--> statement-breakpoint
CREATE UNIQUE INDEX `member_organization_user_unique` ON `member` (`organization_id`,`user_id`);
