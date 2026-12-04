ALTER TABLE `fusion_monitors` ADD COLUMN `rr_tier` text DEFAULT 'strict' NOT NULL;
--> statement-breakpoint
ALTER TABLE `fusion_checks` ADD COLUMN `rr_value` real;
--> statement-breakpoint
ALTER TABLE `fusion_checks` ADD COLUMN `rr_tier` text;
