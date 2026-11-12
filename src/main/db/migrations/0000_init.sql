CREATE TABLE `answer` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`application_id` integer NOT NULL,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`origin` text NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `application`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `answer_application_idx` ON `answer` (`application_id`);--> statement-breakpoint
CREATE TABLE `app_setting` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `application` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`channel` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`prepared_at` text,
	`applied_at` text,
	`tracker_row_id` text,
	`tailored_resume` text,
	`grounding_issues` text DEFAULT '[]' NOT NULL,
	`missing_skills` text DEFAULT '[]' NOT NULL,
	`cover_letter` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `application_job_uq` ON `application` (`job_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `application_tracker_row_uq` ON `application` (`tracker_row_id`);--> statement-breakpoint
CREATE INDEX `application_applied_at_idx` ON `application` (`applied_at`);--> statement-breakpoint
CREATE INDEX `application_status_idx` ON `application` (`status`);--> statement-breakpoint
CREATE TABLE `artifact` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`application_id` integer NOT NULL,
	`kind` text NOT NULL,
	`path` text NOT NULL,
	`sha256` text NOT NULL,
	`ats_report` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `application`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artifact_application_idx` ON `artifact` (`application_id`);--> statement-breakpoint
CREATE TABLE `company` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`ats_type` text NOT NULL,
	`board_slug` text,
	`discovered_via` text NOT NULL,
	`last_polled_at` text,
	`archived_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "company_board_slug_lower" CHECK("company"."board_slug" IS NULL OR "company"."board_slug" = lower("company"."board_slug")),
	CONSTRAINT "company_name_key_nonempty" CHECK(length("company"."name_key") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `company_ats_board_uq` ON `company` (`ats_type`,`board_slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `company_name_key_uq` ON `company` (`name_key`) WHERE "company"."board_slug" IS NULL;--> statement-breakpoint
CREATE TABLE `content_item` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`section` text NOT NULL,
	`text` text NOT NULL,
	`fields` text DEFAULT '{}' NOT NULL,
	`source_kind` text NOT NULL,
	`source_ref` text NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`order` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `content_item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `content_item_parent_idx` ON `content_item` (`parent_id`);--> statement-breakpoint
CREATE INDEX `content_item_section_idx` ON `content_item` (`section`);--> statement-breakpoint
CREATE TABLE `discovery_run` (
	`id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`trigger` text NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	`lease_expires_at` text NOT NULL,
	`jobs_found` integer DEFAULT 0 NOT NULL,
	`jobs_new` integer DEFAULT 0 NOT NULL,
	`per_source` text DEFAULT '[]' NOT NULL,
	`errors` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discovery_run_single_running_uq` ON `discovery_run` (`state`) WHERE "discovery_run"."state" = 'running';--> statement-breakpoint
CREATE INDEX `discovery_run_started_idx` ON `discovery_run` (`started_at`);--> statement-breakpoint
CREATE TABLE `job` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`url` text NOT NULL,
	`apply_url` text,
	`apply_email` text,
	`ats_type` text NOT NULL,
	`board_slug` text,
	`title` text NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`city` text,
	`province` text,
	`remote` text DEFAULT 'unknown' NOT NULL,
	`level` text DEFAULT 'unknown' NOT NULL,
	`role_family` text NOT NULL,
	`lang` text DEFAULT 'unknown' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`dedupe_hash` text NOT NULL,
	`posted_at` text,
	`discovered_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`review_state` text DEFAULT 'new' NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "job_apply_target" CHECK("job"."apply_url" IS NOT NULL OR "job"."apply_email" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_source_external_uq` ON `job` (`source`,`external_id`);--> statement-breakpoint
CREATE INDEX `job_dedupe_hash_idx` ON `job` (`dedupe_hash`);--> statement-breakpoint
CREATE INDEX `job_url_idx` ON `job` (`url`);--> statement-breakpoint
CREATE INDEX `job_company_idx` ON `job` (`company_id`);--> statement-breakpoint
CREATE INDEX `job_review_state_idx` ON `job` (`review_state`);--> statement-breakpoint
CREATE TABLE `llm_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`task` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`estimated_cost_usd` real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `llm_usage_at_idx` ON `llm_usage` (`at`);--> statement-breakpoint
CREATE TABLE `match` (
	`job_id` integer PRIMARY KEY NOT NULL,
	`score` integer NOT NULL,
	`matched_skills` text NOT NULL,
	`missing_skills` text NOT NULL,
	`model` text NOT NULL,
	`scored_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "match_score_range" CHECK("match"."score" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE INDEX `match_score_idx` ON `match` (`score`);--> statement-breakpoint
CREATE TABLE `profile` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`field` text NOT NULL,
	`value_encrypted` blob NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `profile_field_uq` ON `profile` (`field`);