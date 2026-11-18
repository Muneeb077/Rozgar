ALTER TABLE `answer` ADD `sentences` text;--> statement-breakpoint
ALTER TABLE `application` ADD `letter_sentences` text DEFAULT '[]' NOT NULL;