ALTER TABLE `oauth_access_token` ADD `consent_id` text;--> statement-breakpoint
ALTER TABLE `oauth_refresh_token` ADD `consent_id` text;