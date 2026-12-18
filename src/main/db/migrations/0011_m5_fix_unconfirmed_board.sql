-- B5-B02: adds 'unconfirmed_board' to the watch_status_reason CHECK. Hand-written instead of
-- drizzle-kit's `company` table rebuild (company is an FK parent of job; see 0010 and schema.ts):
-- the reason column is swapped through a temporary column, so no table is dropped and no row moves.
ALTER TABLE `company` ADD `watch_status_reason_m5fix` text;--> statement-breakpoint
UPDATE `company` SET `watch_status_reason_m5fix` = `watch_status_reason`;--> statement-breakpoint
ALTER TABLE `company` DROP COLUMN `watch_status_reason`;--> statement-breakpoint
ALTER TABLE `company` ADD `watch_status_reason` text CONSTRAINT "company_watch_status_reason" CHECK("watch_status_reason" IS NULL OR "watch_status_reason" IN ('no_link', 'not_a_careers_page', 'shared_link', 'job_aggregator', 'no_https', 'redirects_elsewhere', 'needs_javascript', 'robots_disallowed', 'http_error', 'too_large', 'not_html', 'unconfirmed_board'));--> statement-breakpoint
UPDATE `company` SET `watch_status_reason` = `watch_status_reason_m5fix`;--> statement-breakpoint
ALTER TABLE `company` DROP COLUMN `watch_status_reason_m5fix`;
