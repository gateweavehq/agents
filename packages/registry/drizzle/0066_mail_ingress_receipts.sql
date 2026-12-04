CREATE TABLE `mail_ingress_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`attempt_id` text,
	`run_id` text,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mail_ingress_receipts_expiry_idx` ON `mail_ingress_receipts` (`expires_at`);
--> statement-breakpoint
INSERT INTO `mail_ingress_receipts` (`id`, `attempt_id`, `run_id`, `expires_at`)
SELECT d.id,
	CASE WHEN d.status = 'accepted' THEN d.attempt_id END,
	CASE WHEN d.status = 'started' THEN d.run_id END,
	d.received_at + 86400000
FROM `trigger_deliveries` d
JOIN `triggers` t ON t.id = d.trigger_id
WHERE t.mail_ingress IS NOT NULL AND d.event = 'message.received'
	AND d.id LIKE 'mail-received:%' AND d.status IN ('accepted', 'started', 'skipped');
