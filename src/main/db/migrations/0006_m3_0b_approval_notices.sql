CREATE TABLE `app_notice` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`message` text NOT NULL,
	`at` text NOT NULL,
	`dismissed_at` text
);
--> statement-breakpoint
ALTER TABLE `application` ADD `revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `application` ADD `approved_revision` integer;--> statement-breakpoint
ALTER TABLE `job` ADD `missed_polls` integer DEFAULT 0 NOT NULL;