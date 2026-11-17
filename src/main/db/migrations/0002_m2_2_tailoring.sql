CREATE TABLE `job_skills` (
	`job_id` integer PRIMARY KEY NOT NULL,
	`job_hash` text NOT NULL,
	`required` text NOT NULL,
	`nice_to_have` text NOT NULL,
	`model` text NOT NULL,
	`extracted_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `resume_template` (
	`id` integer PRIMARY KEY NOT NULL,
	`template` text NOT NULL,
	`source_name` text NOT NULL,
	`imported_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "resume_template_singleton" CHECK("resume_template"."id" = 1)
);
