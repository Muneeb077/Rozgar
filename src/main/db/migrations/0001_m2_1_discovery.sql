CREATE TABLE `board_probe` (
	`name_key` text PRIMARY KEY NOT NULL,
	`probed_at` text NOT NULL,
	`found` integer NOT NULL,
	`ats_type` text,
	`board_slug` text
);
--> statement-breakpoint
CREATE INDEX `board_probe_probed_at_idx` ON `board_probe` (`probed_at`);--> statement-breakpoint
CREATE TABLE `board_validator` (
	`company_id` integer PRIMARY KEY NOT NULL,
	`etag` text,
	`last_modified` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `source_quota` (
	`source` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`requests_used` integer DEFAULT 0 NOT NULL,
	`quota_remaining` integer,
	`paused_until` text,
	`last_fetched_at` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "source_quota_used_nonneg" CHECK("source_quota"."requests_used" >= 0)
);
--> statement-breakpoint
ALTER TABLE `job` ADD `queued_at` text;--> statement-breakpoint
ALTER TABLE `job` ADD `last_seen_at` text;--> statement-breakpoint
CREATE INDEX `job_queued_at_idx` ON `job` (`queued_at`);--> statement-breakpoint
CREATE INDEX `job_source_board_idx` ON `job` (`source`,`board_slug`);