CREATE TABLE `env_secret_generations` (
	`asset_id` text NOT NULL,
	`name` text NOT NULL,
	`generation` text NOT NULL,
	PRIMARY KEY(`asset_id`, `name`),
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
