ALTER TABLE `fusion_watches` ADD COLUMN `end_reason` text;
--> statement-breakpoint
ALTER TABLE `fusion_watches` ADD COLUMN `cleared` integer DEFAULT 0 NOT NULL;
