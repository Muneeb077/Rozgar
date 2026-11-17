CREATE TABLE `board_backlog` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ats_type` text NOT NULL,
	`board_slug` text NOT NULL,
	`name` text NOT NULL,
	`discovered_via` text NOT NULL,
	`queued_at` text NOT NULL,
	CONSTRAINT "board_backlog_slug_lower" CHECK("board_backlog"."board_slug" = lower("board_backlog"."board_slug"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `board_backlog_ats_board_uq` ON `board_backlog` (`ats_type`,`board_slug`);