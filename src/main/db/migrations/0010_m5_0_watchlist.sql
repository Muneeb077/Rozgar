CREATE TABLE `import_batch` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_name` text NOT NULL,
	`imported_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`counts_json` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `robots_cache` (
	`host` text PRIMARY KEY NOT NULL,
	`fetched_at` text NOT NULL,
	`rules_json` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `watch_alert` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`url` text NOT NULL,
	`detected_at` text NOT NULL,
	`lines_json` text NOT NULL,
	`dismissed_at` text,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `watch_alert_dismissed_detected_idx` ON `watch_alert` (`dismissed_at`,`detected_at`);--> statement-breakpoint
CREATE INDEX `watch_alert_company_idx` ON `watch_alert` (`company_id`);--> statement-breakpoint
CREATE TABLE `watch_page` (
	`company_id` integer PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`etag` text,
	`last_modified` text,
	`content_hash` text,
	`lines_json` text,
	`last_checked_at` text,
	`last_status` integer,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`suggested_ats` text,
	`suggested_slug` text,
	`suggested_ref` text,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `board_backlog` ADD `board_ref` text;--> statement-breakpoint
ALTER TABLE `company` ADD `board_ref` text;--> statement-breakpoint
ALTER TABLE `company` ADD `careers_url` text;--> statement-breakpoint
ALTER TABLE `company` ADD `website` text;--> statement-breakpoint
ALTER TABLE `company` ADD `province` text;--> statement-breakpoint
ALTER TABLE `company` ADD `city` text;--> statement-breakpoint
ALTER TABLE `company` ADD `link_type_hint` text;--> statement-breakpoint
ALTER TABLE `company` ADD `watch_mode` text DEFAULT 'board' NOT NULL CONSTRAINT "company_watch_mode" CHECK("watch_mode" IN ('board', 'page'));--> statement-breakpoint
ALTER TABLE `company` ADD `enabled` integer DEFAULT true NOT NULL CONSTRAINT "company_enabled_bool" CHECK("enabled" IN (0, 1));--> statement-breakpoint
ALTER TABLE `company` ADD `watch_status` text DEFAULT 'ok' NOT NULL CONSTRAINT "company_watch_status" CHECK("watch_status" IN ('ok', 'needs_review', 'unreachable'));--> statement-breakpoint
ALTER TABLE `company` ADD `watch_status_reason` text CONSTRAINT "company_watch_status_reason" CHECK("watch_status_reason" IS NULL OR "watch_status_reason" IN ('no_link', 'not_a_careers_page', 'shared_link', 'job_aggregator', 'no_https', 'redirects_elsewhere', 'needs_javascript', 'robots_disallowed', 'http_error', 'too_large', 'not_html'));--> statement-breakpoint
ALTER TABLE `company` ADD `import_batch_id` integer;--> statement-breakpoint
CREATE INDEX `company_enabled_mode_idx` ON `company` (`enabled`,`watch_mode`);